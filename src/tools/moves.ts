// Shared plumbing for every confirm-gated BGA move tool.
//
// Moves follow BGA's framework client (docs/PLAN.md): GET
// /<gameserver>/<game>/<game>/<action>.html?<args>&lock=<uuid v4>&table=<id>
// &noerrortracking=true with the request-token header (+ testuser=<seat> for a
// hot-seat seat). The format was verified live on 2026-12-01 by a whole Can't
// Stop game; an action not yet seen to work live keeps MOVE_CAVEAT in its
// preview (pass `verified: true` only for actions that have been).
//
// Each move is gated with mcp-utils `confirmWrite`: the first call reads the
// table and answers a preview + confirmToken that binds the request (minus the
// per-send `lock`), the signed-in account, the table and the game's move
// number (`notifications.move_nbr`), so a token approved before the game moved
// on is refused. The preview always says whether the table is ranked.

import {
  CONFIRM_FLOW_SENTENCE,
  CONFIRM_INJECTION_RULE,
  McpToolError,
  confirmWrite,
  minifiedResult,
  toolAnnotations,
  unknownOutcomeReason,
  writeOrUnknown,
} from '@chrischall/mcp-utils';
import type { ServerContext } from '@modelcontextprotocol/server';
import { BgaApiError, newLockId, type BgaClient, type QueryValue } from '../client.js';
import { gameRefOf, getGamedatas, getTableRecord, isRanked, stateName, tableUrl, turnOf, type GameRef } from '../tables.js';

type Rec = Record<string, unknown>;

export const asRec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
export const str = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : undefined;

/** The confirm-flow sentence every move tool's description ends with. */
export const GATE = `${CONFIRM_FLOW_SENTENCE} ${CONFIRM_INJECTION_RULE}`;

/**
 * Said in the preview of a move whose action has not been seen to work live. The request envelope (GET,
 * `lock`, `table`, `noerrortracking`, the token header, `testuser` for a hot-seat seat) was verified live
 * on 2026-12-01 by a whole Can't Stop game; each game's own action names and arguments still need their
 * own first live use.
 */
export const MOVE_CAVEAT =
  'This action\'s name and arguments come from the game\'s own web client and had not yet been seen to work ' +
  'live when this tool was written (the request format itself is verified): make the first one at a friendly / ' +
  'unranked table and check the game page after.';

/** Said in the description of every move tool whose action shape comes only from BGA's game bundle. */
export const FRAMEWORK_DERIVED =
  'The request format is live-verified (a whole Can\'t Stop game, 2026-12-01), but this game\'s action names and ' +
  'argument shapes come from its own client code and are NOT yet live-verified: try it first at a friendly / ' +
  'unranked table and check the game page after.';

/** What a preview says about the table's ranked status. */
export function rankedNote(ranked: boolean | undefined): string {
  if (ranked === true) {
    return 'This table is RANKED. Board Game Arena treats outside assistance in ranked games as cheating — ' +
      'only send this if the move is your own decision.';
  }
  if (ranked === false) return 'This table is unranked (friendly).';
  return 'Board Game Arena did not say whether this table is ranked — treat it as ranked.';
}

export const moveAnnotations = (title: string) =>
  toolAnnotations({ title, readOnly: false, destructive: true, idempotent: false, openWorld: true });

export interface MovePlan {
  rec: Rec;
  ref: GameRef;
  gd: Rec;
  me: string;
}

/**
 * Read a table for a move: record, where it is served, gamedatas and the
 * signed-in user. With `game`, a table of another game is refused.
 */
export async function readGameTable(
  client: BgaClient,
  tableId: number,
  game?: { name: string; label: string },
): Promise<MovePlan> {
  const rec = await getTableRecord(client, tableId);
  const ref = gameRefOf(rec, tableId);
  if (game && ref.game !== game.name) {
    throw new BgaApiError(`Table ${tableId} is ${ref.game}, not ${game.label}.`, undefined, 'Use bga_get_game_state for other games.');
  }
  const [gd, me] = await Promise.all([getGamedatas(client, ref), client.userId()]);
  return { rec, ref, gd, me };
}

/** Refuse when gamedatas says it is clearly someone else's turn (a single other active player). */
export function refuseIfNotMyTurn(plan: MovePlan, hint: string): void {
  if (turnOf(plan.gd, plan.me).turn === 'waiting') {
    throw new McpToolError(`It is not your turn at table ${plan.ref.tableId}.`, { hint });
  }
}

/** The state name and whose turn, for a preview (no player names: those are player-written). */
export function stateNote(plan: MovePlan): Rec {
  return { state: stateName(plan.gd) ?? 'unknown', turn: turnOf(plan.gd, plan.me).turn };
}

export interface GatedMove {
  tool: string;
  /** The game's display name, for the preview. */
  gameLabel: string;
  action: string;
  summary: string;
  plan: MovePlan;
  gameArgs: Record<string, QueryValue>;
  preview: Rec;
  args: Rec;
  confirmToken: string | undefined;
  /** What to read after the move was sent. */
  next: string;
  /** The action has been seen to work live: no caveat in the preview. */
  verified?: boolean;
}

/** Gate, then send one game action; a sent-but-unanswered move is an "unknown" result, not an error. */
export async function gatedMove(
  client: BgaClient,
  ctx: ServerContext,
  o: GatedMove,
): Promise<NonNullable<Awaited<ReturnType<typeof confirmWrite>>>> {
  const { rec, ref, gd, me } = o.plan;
  const ranked = isRanked(rec);
  const path = `/${ref.gameserver}/${ref.game}/${ref.game}/${o.action}.html`;
  const boundQuery = { ...o.gameArgs, table: ref.tableId, noerrortracking: true };
  const moveNbr = str(asRec(gd.notifications).move_nbr);
  const url = tableUrl(rec);
  const gate = await confirmWrite(ctx, {
    tool: o.tool,
    action: `bga.${ref.game}.${o.action}`,
    summary: o.summary,
    account: `user ${me}`,
    target: ref.tableId,
    revision: moveNbr ?? null,
    request: { method: 'GET', path, query: boundQuery },
    preview: {
      table: ref.tableId,
      game: o.gameLabel,
      ranked: ranked ?? 'unknown',
      ranked_note: rankedNote(ranked),
      ...(url ? { game_page: url } : {}),
      ...o.preview,
      note: 'A fresh lock id (uuid) is added to the request when it is sent, as BGA\'s own client does.',
      ...(o.verified ? {} : { caveat: MOVE_CAVEAT }),
    },
    args: o.args,
    confirmToken: o.confirmToken,
  });
  if (gate) return gate;
  const sent = await writeOrUnknown(
    () => client.bgaAction(path, { ...o.gameArgs, lock: newLockId(), table: ref.tableId, noerrortracking: true }),
    (err) =>
      minifiedResult({
        status: 'unknown',
        table_id: ref.tableId,
        action: o.action,
        warning:
          `Board Game Arena did not confirm this move (${unknownOutcomeReason(err)}), so it may already have ` +
          `been played. Re-read the table with bga_get_game_state before trying again; do not resend blindly.`,
      }),
  );
  if (!sent.ok) return sent.result;
  return minifiedResult({
    status: 'sent',
    table_id: ref.tableId,
    action: o.action,
    move: o.summary,
    ...(sent.value !== null && sent.value !== undefined ? { bga_answer: sent.value } : {}),
    next: o.next,
  });
}
