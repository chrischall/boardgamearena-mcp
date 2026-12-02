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
import { gameRefOf, getGamedatas, getTableRecord, isInPlay, stateName, type GameRef, type Turn } from '../tables.js';
import { RANKED_WARNING, bgaResult, untrustedDescription } from '../view.js';
import { bgaMeta } from './hints.js';
import { readAnnotations, tableIdArg } from './common.js';
import { asRec, classifyTurn, str } from './moves.js';

// ---------------------------------------------------------------------------
// Waiting

export type WaitPoll =
  | { kind: 'turn'; turn: Turn; state_name?: string; active_player?: string; seat?: 'you' | 'hotseat' }
  | { kind: 'ended'; status: string; endgame_reason?: string }
  /** The table is still being set up or filled (`open`, `asyncopen`, …): keep waiting. */
  | { kind: 'not_started'; status: string };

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
  /** False while the table has not started yet (only then). */
  started?: false;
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
    if (p.kind === 'not_started') {
      const base = { ended: false, started: false as const, polls, waited_ms: waited, status: p.status };
      const left = o.timeoutMs - waited;
      if (left <= 0) return { your_turn: false, timed_out: true, ...base };
      o.signal?.throwIfAborted();
      await sleep(Math.min(o.intervalMs, left), o.signal);
      continue;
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

/** Table statuses before the game starts: being set up, or open for players to join. */
const NOT_STARTED = new Set(['init', 'open', 'asyncinit', 'asyncopen', 'setup', 'tournamentopen']);

/** The game-end state: the table record says how it ended (and soon leaves play). */
const isGameEnd = (gd: Record<string, unknown>) => stateName(gd) === 'gameEnd' || str(asRec(gd.gamestate).id) === '99';

/**
 * The poll for one table, across the polls of one wait. The table record is read on the first poll, again at
 * the game-end state or when a gamedatas read fails, and on every poll while the table has not started; once
 * the game is in play each poll reads gamedatas only.
 */
export function tablePoller(client: BgaClient, tableId: number): () => Promise<WaitPoll> {
  let table: { rec: Record<string, unknown>; ref: GameRef; me: string } | undefined;
  /** Read the table record: a poll result when it is not in play, else undefined (and `table` is set). */
  const readRecord = async (): Promise<WaitPoll | undefined> => {
    table = undefined;
    const rec = await getTableRecord(client, tableId);
    const status = str(rec.status) ?? 'unknown';
    if (NOT_STARTED.has(status)) return { kind: 'not_started', status };
    if (!isInPlay(status)) {
      // finished, archive, or anything else not in play and not before it: the game is over.
      const reason = str(asRec(rec.result).endgame_reason);
      return { kind: 'ended', status, ...(reason !== undefined ? { endgame_reason: reason } : {}) };
    }
    table = { rec, ref: gameRefOf(rec, tableId), me: await client.userId() };
    return undefined;
  };
  return async () => {
    if (table === undefined) {
      const r = await readRecord();
      if (r) return r;
    }
    let gd: Record<string, unknown>;
    try {
      gd = await getGamedatas(client, table!.ref);
    } catch (e) {
      // The game may have ended (or moved): the record says. Still in play, the failure stands.
      const r = await readRecord();
      if (r) return r;
      throw e;
    }
    if (isGameEnd(gd)) {
      const r = await readRecord();
      if (r) return r;
    }
    const t = classifyTurn(table!.rec, gd, table!.me);
    return {
      kind: 'turn',
      turn: t.turn,
      ...(t.seat !== undefined ? { seat: t.seat } : {}),
      ...(t.state_name !== undefined ? { state_name: t.state_name } : {}),
      ...(t.active_player !== undefined ? { active_player: t.active_player } : {}),
    };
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
          'waiting. A table that has not started yet (open, setup …) is not over: it keeps waiting and times out ' +
          'with `started: false`. Any game. Pair it with bga_play_recommended to play a whole game of one this MCP advises. ' +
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
        poll: tablePoller(client, table_id),
        timeoutMs: (timeout_seconds ?? DEFAULT_TIMEOUT_SECONDS) * 1000,
        intervalMs: (poll_seconds ?? 5) * 1000,
        ...(signal ? { signal } : {}),
      });
      const next = r.ended
        ? 'The game is over: bga_get_table has the result.'
        : r.started === false
          ? `The game has not started yet (table status ${r.status}): call bga_wait_for_turn again to keep waiting, or bga_get_table to see who has joined.`
          : r.your_turn
          ? 'It is your move: bga_get_game_state, or bga_play_recommended at a game this MCP advises.'
          : 'Not your turn yet: call bga_wait_for_turn again to keep waiting.';
      return bgaResult({ table_id: String(table_id), ...r, next });
    },
  );
}
