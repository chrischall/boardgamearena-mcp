// The confirm gate every move goes through, whichever tool sends it (a plugin's
// typed tool, bga_perform_action or bga_play_recommended). Split from ./moves.ts
// so the plugin SDK can use the move helpers without importing the plugin
// registry (the gate reads each action's `verified` flag from it).

import { confirmWrite, minifiedResult, unknownOutcomeReason, writeOrUnknown } from '@chrischall/mcp-utils';
import type { ServerContext } from '@modelcontextprotocol/server';
import { newLockId, type BgaClient, type QueryValue } from '../client.js';
import { actionSpec } from '../plugin-host/registry.js';
import { isRanked, tableUrl } from '../tables.js';
import { MOVE_CAVEAT, asRec, rankedNote, str, type MovePlan } from './moves.js';

import type { Rec } from '../records.js';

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
}

/** Gate, then send one game action; a sent-but-unanswered move is an "unknown" result, not an error. */
export async function gatedMove(
  client: BgaClient,
  ctx: ServerContext,
  o: GatedMove,
): Promise<NonNullable<Awaited<ReturnType<typeof confirmWrite>>>> {
  const { rec, ref, gd, me, actor } = o.plan;
  const ranked = isRanked(rec);
  const path = `/${ref.gameserver}/${ref.game}/${ref.game}/${o.action}.html`;
  // A hot-seat seat's move goes out as that seat (testuser), as BGA's hot-seat view sends it.
  const seat = actor !== me ? { testuser: actor } : {};
  const boundQuery = { ...o.gameArgs, ...seat, table: ref.tableId, noerrortracking: true };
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
      // Whether a live game verified the action is the game plugin's to say (src/plugins/<game>.ts).
      ...(actionSpec(ref.game, o.action)?.verified ? {} : { caveat: MOVE_CAVEAT }),
    },
    args: o.args,
    confirmToken: o.confirmToken,
  });
  if (gate) return gate;
  const sent = await writeOrUnknown(
    () => client.bgaAction(path, { ...o.gameArgs, ...seat, lock: newLockId(), table: ref.tableId, noerrortracking: true }),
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
