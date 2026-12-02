// Whole-game play: wait for your turn, then play the advisor's pick.
//
// `bga_wait_for_turn` is a read-only poll (any game). Paired with
// bga_play_recommended (./play.ts) or a plugin's typed *_play_recommended tool,
// looping the two plays a whole game. Autoplay is refused outright on ranked (or
// unknown) tables: a bot playing for you in ranked play is precisely what BGA's
// rules forbid.

import { currentCallSignal } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { BgaClient } from '../client.js';
import { gameRefOf, getGamedatas, getTableRecord, turnOf, type Turn } from '../tables.js';
import { RANKED_WARNING, bgaResult, untrustedDescription } from '../view.js';
import { bgaMeta } from './hints.js';
import { readAnnotations, tableIdArg } from './common.js';
import { asRec, hotseatSeats, stillToAct, str } from './moves.js';

// ---------------------------------------------------------------------------
// Waiting

export type WaitPoll =
  | { kind: 'turn'; turn: Turn; state_name?: string; active_player?: string; seat?: 'you' | 'hotseat' }
  | { kind: 'ended'; status: string; endgame_reason?: string };

export interface WaitResult {
  your_turn: boolean;
  ended: boolean;
  timed_out: boolean;
  polls: number;
  waited_ms: number;
  state_name?: string;
  turn?: Turn;
  active_player?: string;
  seat?: 'you' | 'hotseat';
  status?: string;
  endgame_reason?: string;
}

export interface WaitOptions {
  poll: () => Promise<WaitPoll>;
  timeoutMs: number;
  intervalMs: number;
  signal?: AbortSignal;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

const realSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal!.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

/** Poll until the table needs you, the game ends, the timeout passes, or the call is cancelled. */
export async function waitForTurn(o: WaitOptions): Promise<WaitResult> {
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? realSleep;
  const start = now();
  let polls = 0;
  for (;;) {
    o.signal?.throwIfAborted();
    const p = await o.poll();
    polls++;
    const waited = now() - start;
    if (p.kind === 'ended') {
      return {
        your_turn: false,
        ended: true,
        timed_out: false,
        polls,
        waited_ms: waited,
        status: p.status,
        ...(p.endgame_reason !== undefined ? { endgame_reason: p.endgame_reason } : {}),
      };
    }
    const base = {
      ended: false,
      polls,
      waited_ms: waited,
      turn: p.turn,
      ...(p.state_name !== undefined ? { state_name: p.state_name } : {}),
      ...(p.active_player !== undefined ? { active_player: p.active_player } : {}),
      ...(p.seat !== undefined ? { seat: p.seat } : {}),
    };
    if (p.turn === 'yours' || p.turn === 'everyone') return { your_turn: true, timed_out: false, ...base };
    const left = o.timeoutMs - waited;
    if (left <= 0) return { your_turn: false, timed_out: true, ...base };
    o.signal?.throwIfAborted();
    await sleep(Math.min(o.intervalMs, left), o.signal);
  }
}

/** Table statuses of a game in play: realtime, and turn-based (`asyncplay`, live 2026-12-02). */
const IN_PLAY = new Set(['play', 'asyncplay']);

/** One poll of a table: ended (not in play), or whose turn it is. */
async function pollTable(client: BgaClient, tableId: number): Promise<WaitPoll> {
  const rec = await getTableRecord(client, tableId);
  const status = str(rec.status) ?? 'unknown';
  if (!IN_PLAY.has(status)) {
    const reason = str(asRec(rec.result).endgame_reason);
    return { kind: 'ended', status, ...(reason !== undefined ? { endgame_reason: reason } : {}) };
  }
  const ref = gameRefOf(rec, tableId);
  const [gd, me] = await Promise.all([getGamedatas(client, ref), client.userId()]);
  const t = turnOf(gd, me);
  const seats = hotseatSeats(rec);
  // Where several act at once, 'everyone' is only the user's turn while the user or one of their
  // hot-seat seats is still to act: once they have all played, it waits on the others.
  const multi = stillToAct(gd);
  let turn: Turn = t.turn;
  let seat: 'you' | 'hotseat' | undefined;
  if (multi !== undefined) {
    if (multi.includes(me)) [turn, seat] = ['yours', 'you'];
    else if (multi.some((id) => seats.includes(id))) [turn, seat] = ['yours', 'hotseat'];
    else turn = 'waiting';
  } else if (t.turn === 'yours') seat = 'you';
  else if (t.turn === 'waiting' && t.active_player !== undefined && seats.includes(t.active_player)) [turn, seat] = ['yours', 'hotseat'];
  return {
    kind: 'turn',
    turn,
    ...(seat !== undefined ? { seat } : {}),
    ...(t.state_name !== undefined ? { state_name: t.state_name } : {}),
    ...(t.active_player !== undefined ? { active_player: t.active_player } : {}),
  };
}

const DEFAULT_TIMEOUT_SECONDS = 120;

// ---------------------------------------------------------------------------
// Tools

export function registerAutoplayTools(server: McpServer, client: BgaClient): void {
  server.registerTool(
    'bga_wait_for_turn',
    {
      title: 'Wait for your turn',
      description: untrustedDescription(
        'Wait until a Board Game Arena table needs your move: polls the table every few seconds and returns as ' +
          'soon as it is your turn (or a hot-seat seat\'s, `seat: "hotseat"`, or a state where several players act at once and you or a hot-seat seat still has to), when the game has ended (with the end ' +
          'reason), or at the timeout (default 120 s, max 600 s) with your_turn false — call again to keep ' +
          'waiting. Any game. Pair it with bga_play_recommended to play a whole game of one this MCP advises. ' +
          `${RANKED_WARNING} Read-only.`,
      ),
      annotations: readAnnotations('Wait for your turn'),
      _meta: bgaMeta('lookup', { aliases: ['wait for my turn', 'is it my turn yet', 'wait for opponent'] }),
      inputSchema: z.object({
        table_id: tableIdArg,
        timeout_seconds: z.coerce
          .number()
          .int()
          .min(1)
          .max(600)
          .optional()
          .describe(`Give up after this many seconds (default ${DEFAULT_TIMEOUT_SECONDS}, max 600).`),
        poll_seconds: z.coerce
          .number()
          .int()
          .min(2)
          .max(60)
          .optional()
          .describe('Seconds between checks (default 5).'),
      }),
    },
    async ({ table_id, timeout_seconds, poll_seconds }) => {
      const signal = currentCallSignal();
      const r = await waitForTurn({
        poll: () => pollTable(client, table_id),
        timeoutMs: (timeout_seconds ?? DEFAULT_TIMEOUT_SECONDS) * 1000,
        intervalMs: (poll_seconds ?? 5) * 1000,
        ...(signal ? { signal } : {}),
      });
      const next = r.ended
        ? 'The game is over: bga_get_table has the result.'
        : r.your_turn
          ? 'It is your move: bga_get_game_state, or bga_play_recommended at a game this MCP advises.'
          : 'Not your turn yet: call bga_wait_for_turn again to keep waiting.';
      return bgaResult({ table_id: String(table_id), ...r, next });
    },
  );
}
