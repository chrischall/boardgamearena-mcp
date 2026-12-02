// Whole-game play: wait for your turn, then play the advisor's pick.
//
// `bga_wait_for_turn` is a read-only poll (any game). `bga_cantstop_play_recommended`
// plays whatever Can't Stop decision is pending, exactly as bga_cantstop_advise
// recommends, through the same confirm gate as the hand-picked moves. Looping the
// two plays a whole game. Autoplay is refused outright on ranked (or unknown) tables:
// a bot playing for you in ranked play is precisely what BGA's rules forbid.

import { McpToolError, confirmTokenParam, currentCallSignal } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { BgaClient } from '../client.js';
import { adviseCantStop, bustProbability, normalizeBoard } from '../games/cantstop.js';
import { phpAssoc } from '../client.js';
import { gameRefOf, getGamedatas, getTableRecord, isRanked, stateName, turnOf, type Turn } from '../tables.js';
import { RANKED_WARNING, bgaResult, untrustedDescription } from '../view.js';
import { bgaMeta } from './hints.js';
import { readAnnotations, tableIdArg } from './common.js';
import { GATE, asRec, gatedMove, moveAnnotations, readGameTable, str } from './moves.js';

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

/** One poll of a table: ended (not in play), or whose turn it is. */
async function pollTable(client: BgaClient, tableId: number): Promise<WaitPoll> {
  const rec = await getTableRecord(client, tableId);
  const status = str(rec.status) ?? 'unknown';
  if (status !== 'play') {
    const reason = str(asRec(rec.result).endgame_reason);
    return { kind: 'ended', status, ...(reason !== undefined ? { endgame_reason: reason } : {}) };
  }
  const ref = gameRefOf(rec, tableId);
  const [gd, me] = await Promise.all([getGamedatas(client, ref), client.userId()]);
  const t = turnOf(gd, me);
  const hotseat = t.turn === 'waiting' && t.active_player !== undefined && hotseatSeats(rec).includes(t.active_player);
  return {
    kind: 'turn',
    turn: hotseat ? 'yours' : t.turn,
    ...(t.turn === 'yours' ? { seat: 'you' as const } : hotseat ? { seat: 'hotseat' as const } : {}),
    ...(t.state_name !== undefined ? { state_name: t.state_name } : {}),
    ...(t.active_player !== undefined ? { active_player: t.active_player } : {}),
  };
}

const DEFAULT_TIMEOUT_SECONDS = 120;

/**
 * The hot-seat seats of a table: extra players the signed-in user plays from the
 * same account. BGA names them `_hotseat01`, `_hotseat02`… (regular usernames
 * cannot start with "_"; the game page also marks them `type: "hotseat"`), and
 * its client sends each seat's moves with `testuser=<seat id>`.
 */
export function hotseatSeats(rec: Record<string, unknown>): string[] {
  return Object.entries(phpAssoc(rec.players))
    .filter(([, p]) => /^_hotseat\d*$/.test(str(asRec(p).fullname) ?? ''))
    .map(([id]) => id);
}

// ---------------------------------------------------------------------------
// Tools

export function registerAutoplayTools(server: McpServer, client: BgaClient): void {
  server.registerTool(
    'bga_wait_for_turn',
    {
      title: 'Wait for your turn',
      description: untrustedDescription(
        'Wait until a Board Game Arena table needs your move: polls the table every few seconds and returns as ' +
          'soon as it is your turn (or a hot-seat seat\'s, `seat: "hotseat"`, or a state where every player acts), when the game has ended (with the end ' +
          'reason), or at the timeout (default 120 s, max 600 s) with your_turn false — call again to keep ' +
          'waiting. Any game. Pair it with bga_cantstop_play_recommended to play a whole Can\'t Stop game. ' +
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
          ? 'It is your move: bga_get_game_state (or bga_cantstop_advise / bga_cantstop_play_recommended for Can\'t Stop).'
          : 'Not your turn yet: call bga_wait_for_turn again to keep waiting.';
      return bgaResult({ table_id: String(table_id), ...r, next });
    },
  );

  server.registerTool(
    'bga_cantstop_play_recommended',
    {
      title: "Can't Stop: play the recommended move",
      description:
        "Play the advisor's recommended move for whatever Can't Stop decision is pending at a Board Game Arena " +
        'table: the top-ranked dice pairing (diceChoice), continue or stop as recommended (continueChoice), or ' +
        'confirming a bust (failConfirm) — the same choice bga_cantstop_advise ranks first, sent like the ' +
        'hand-picked move tools. The preview names the move and the reason. At a hot-seat table it also plays the ' +
        'hot-seat seats (from their own point of view, as BGA\'s hot-seat view does). Loop bga_wait_for_turn and ' +
        'this to play a whole game. REFUSED on ranked tables (and when the ranked flag is unknown): autoplay is only for ' +
        `friendly / unranked tables. ${RANKED_WARNING} ${GATE}`,
      annotations: moveAnnotations("Can't Stop: play the recommended move"),
      _meta: bgaMeta('change', { aliases: ["play my can't stop turn", 'autoplay', 'play for me', 'make the best move'] }),
      inputSchema: z.object({
        table_id: tableIdArg,
        confirmToken: confirmTokenParam,
      }),
    },
    async ({ table_id, confirmToken }, ctx) => {
      const plan = await readGameTable(client, table_id, { name: 'cantstop', label: "Can't Stop" });
      const ranked = isRanked(plan.rec);
      if (ranked !== false) {
        throw new McpToolError(
          `Table ${table_id} is ${ranked ? 'RANKED' : 'not known to be unranked'}: autoplay is refused there, because a ` +
            'program playing for you in ranked games breaks Board Game Arena\'s rules.',
          { hint: 'Use a friendly / unranked table, or decide the move yourself with bga_cantstop_advise.' },
        );
      }
      const active = str(asRec(plan.gd.gamestate).active_player);
      const asHotseat = active !== undefined && active !== plan.me && hotseatSeats(plan.rec).includes(active);
      if (active !== plan.me && !asHotseat) {
        throw new McpToolError(`It is not your turn at table ${table_id}.`, {
          hint: 'bga_wait_for_turn waits until it is.',
        });
      }
      // A hot-seat seat is played from its own point of view, as BGA's client does: testuser=<seat>.
      const actor = asHotseat ? active! : plan.me;
      const seatArgs = asHotseat ? { testuser: actor } : {};
      const seatNote = asHotseat ? { seat: `hot-seat player ${actor} (played from your account, as BGA's hot-seat view does)` } : {};
      const state = stateName(plan.gd) ?? 'unknown';
      const advice = adviseCantStop(plan.gd, actor);
      const gs = asRec(plan.gd.gamestate);
      const dice = Array.isArray(asRec(gs.args).dice) ? asRec(gs.args).dice : undefined;
      const common = {
        plan,
        gameLabel: "Can't Stop",
        tool: 'bga_cantstop_play_recommended',
        args: { table_id },
        confirmToken,
        next: 'Call bga_wait_for_turn, then this tool again, until the game ends.',
      };

      if (state === 'diceChoice') {
        const top = advice.dice_choices?.[0];
        if (!top) throw new McpToolError(`Table ${table_id} offers no dice choice to play.`, {});
        return gatedMove(client, ctx, {
          ...common,
          action: 'actDiceChoice',
          verified: true,
          summary: `${top.label} at Can't Stop table ${plan.ref.tableId} (the advisor's top choice)`,
          gameArgs: { combo_id: top.combo_id, combo_side: top.combo_side, ...seatArgs },
          preview: {
            ...seatNote,
            state,
            move: top.label,
            ...(dice ? { dice } : {}),
            why: `Ranked first of ${advice.dice_choices!.length}: progress ${top.progress}, bust chance after ${(top.bust_after * 100).toFixed(1)}%.`,
          },
        });
      }
      if (state === 'continueChoice') {
        const c = advice.continue_or_stop!;
        const go = c.recommendation === 'continue';
        const label = go ? 'Roll again (continue)' : 'Stop and save this turn\'s progress';
        const bust = bustProbability(normalizeBoard(plan.gd, actor).turn);
        return gatedMove(client, ctx, {
          ...common,
          action: 'actContinueChoice',
          verified: true,
          summary: `${label} at Can't Stop table ${plan.ref.tableId} (the advisor's recommendation)`,
          gameArgs: { continue: go, ...seatArgs },
          preview: {
            ...seatNote,
            state,
            move: label,
            why: c.reason,
            bust_chance_next_roll: `${(bust.probability * 100).toFixed(1)}%`,
            rule_of_28_agrees: c.signals_agree,
          },
        });
      }
      if (state === 'failConfirm') {
        return gatedMove(client, ctx, {
          ...common,
          action: 'actFailConfirm',
          summary: `Confirm the bust at Can't Stop table ${plan.ref.tableId} (this turn's progress is lost)`,
          gameArgs: { ...seatArgs },
          preview: { ...seatNote, state, move: 'Confirm the bust: no pairing moves a climber', ...(dice ? { dice } : {}) },
        });
      }
      throw new McpToolError(`Table ${table_id} is in state ${state}: there is no Can't Stop decision to play.`, {
        hint: 'bga_wait_for_turn waits until there is.',
      });
    },
  );
}
