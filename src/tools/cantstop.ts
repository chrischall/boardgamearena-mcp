// Can't Stop tools: the advisor (read-only) and three confirm-gated moves.
//
// Moves follow BGA's framework client (docs/PLAN.md): GET
// /<gameserver>/cantstop/cantstop/<action>.html?<args>&lock=<uuid v4>&table=<id>
// &noerrortracking=true with the request-token header. That shape is derived
// from BGA's own web client and was NOT yet sent live when this was written —
// every preview says so, and the first real move belongs at a friendly /
// unranked table.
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
  confirmTokenParam,
  confirmWrite,
  minifiedResult,
  toolAnnotations,
  unknownOutcomeReason,
  writeOrUnknown,
} from '@chrischall/mcp-utils';
import type { McpServer, ServerContext } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { BgaApiError, newLockId, type BgaClient, type QueryValue } from '../client.js';
import { adviseCantStop, bustProbability, normalizeBoard, optionsFromPossibleMoves } from '../games/cantstop.js';
import { gameRefOf, getGamedatas, getTableRecord, isRanked, stateName, tableUrl, type GameRef } from '../tables.js';
import { RANKED_WARNING, bgaResult, untrustedDescription } from '../view.js';
import { bgaMeta } from './hints.js';
import { readAnnotations, tableIdArg } from './common.js';

type Rec = Record<string, unknown>;

const asRec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const str = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : undefined;

const GAME = 'cantstop';

const GATE = `${CONFIRM_FLOW_SENTENCE} ${CONFIRM_INJECTION_RULE}`;

const MOVE_CAVEAT =
  'The move request follows Board Game Arena\'s own web client and had not yet been confirmed live when this ' +
  'tool was written: make the first one at a friendly / unranked table and check the game page after.';

/** What a preview says about the table's ranked status. */
function rankedNote(ranked: boolean | undefined): string {
  if (ranked === true) {
    return 'This table is RANKED. Board Game Arena treats outside assistance in ranked games as cheating — ' +
      'only send this if the move is your own decision.';
  }
  if (ranked === false) return 'This table is unranked (friendly).';
  return 'Board Game Arena did not say whether this table is ranked — treat it as ranked.';
}

/** Read a Can't Stop table: record, where it is served, gamedatas and the signed-in user. */
async function readTable(client: BgaClient, tableId: number) {
  const rec = await getTableRecord(client, tableId);
  const ref = gameRefOf(rec, tableId);
  if (ref.game !== GAME) {
    throw new BgaApiError(`Table ${tableId} is ${ref.game}, not Can't Stop.`, undefined, 'Use bga_get_game_state for other games.');
  }
  const [gd, me] = await Promise.all([getGamedatas(client, ref), client.userId()]);
  return { rec, ref, gd, me };
}

interface MovePlan {
  rec: Rec;
  ref: GameRef;
  gd: Rec;
  me: string;
}

/** A move is only offered in its own state, on your turn. */
async function readForMove(client: BgaClient, tableId: number, expected: string): Promise<MovePlan> {
  const t = await readTable(client, tableId);
  const state = stateName(t.gd) ?? 'unknown';
  if (state !== expected) {
    throw new McpToolError(`Table ${tableId} is in state ${state}, not ${expected}.`, {
      
      hint: 'Read the table with bga_cantstop_advise to see which move it is waiting on.',
    });
  }
  const active = str(asRec(t.gd.gamestate).active_player);
  if (active !== t.me) {
    throw new McpToolError(`It is not your turn at table ${tableId}.`, {
      
      hint: 'bga_list_tables shows which tables are waiting on you.',
    });
  }
  return t;
}

/** Gate, then send one game action; a sent-but-unanswered move is an "unknown" result, not an error. */
async function gatedMove(
  client: BgaClient,
  ctx: ServerContext,
  o: {
    tool: string;
    action: string;
    summary: string;
    plan: MovePlan;
    gameArgs: Record<string, QueryValue>;
    preview: Rec;
    args: Rec;
    confirmToken: string | undefined;
  },
): Promise<NonNullable<Awaited<ReturnType<typeof confirmWrite>>>> {
  const { rec, ref, gd, me } = o.plan;
  const ranked = isRanked(rec);
  const path = `/${ref.gameserver}/${GAME}/${GAME}/${o.action}.html`;
  const boundQuery = { ...o.gameArgs, table: ref.tableId, noerrortracking: true };
  const moveNbr = str(asRec(gd.notifications).move_nbr);
  const url = tableUrl(rec);
  const gate = await confirmWrite(ctx, {
    tool: o.tool,
    action: `bga.cantstop.${o.action}`,
    summary: o.summary,
    account: `user ${me}`,
    target: ref.tableId,
    revision: moveNbr ?? null,
    request: { method: 'GET', path, query: boundQuery },
    preview: {
      table: ref.tableId,
      game: "Can't Stop",
      ranked: ranked ?? 'unknown',
      ranked_note: rankedNote(ranked),
      ...(url ? { game_page: url } : {}),
      ...o.preview,
      note: 'A fresh lock id (uuid) is added to the request when it is sent, as BGA\'s own client does.',
      caveat: MOVE_CAVEAT,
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
          'been played. Re-read the table with bga_get_game_state or bga_cantstop_advise before trying again; ' +
          'do not resend blindly.',
      }),
  );
  if (!sent.ok) return sent.result;
  return minifiedResult({
    status: 'sent',
    table_id: ref.tableId,
    action: o.action,
    move: o.summary,
    ...(sent.value !== null && sent.value !== undefined ? { bga_answer: sent.value } : {}),
    next: 'Read the new position with bga_cantstop_advise.',
  });
}

const moveAnnotations = (title: string) =>
  toolAnnotations({ title, readOnly: false, destructive: true, idempotent: false, openWorld: true });

const die = z.coerce.number().int().min(1).max(6);

export function registerCantStopTools(server: McpServer, client: BgaClient): void {
  server.registerTool(
    'bga_cantstop_advise',
    {
      title: "Can't Stop advice",
      description: untrustedDescription(
        "Advise on your Can't Stop turn at a Board Game Arena table. Reads the live position and returns the " +
          'board per column (length, your steps, the neutral climbers\' steps, opponents\' steps, who won it), ' +
          'the exact chance the next roll busts (all 1296 rolls of four dice), and — depending on the state — the ' +
          'dice choices BGA offers ranked best first (progress, columns near the top, fewer new climbers, ' +
          'columns an opponent is not about to win, bust odds after), a continue-or-stop recommendation (exact ' +
          'one-roll expectation, with the "rule of 28" as a second opinion), or that the roll is a bust. Pass ' +
          `\`dice\` to rank a what-if roll instead. ${RANKED_WARNING} Read-only.`,
      ),
      annotations: readAnnotations("Can't Stop advice"),
      _meta: bgaMeta('lookup', {
        aliases: ["can't stop", 'cant stop advice', 'should i stop', 'bust odds', 'which dice'],
      }),
      inputSchema: z.object({
        table_id: tableIdArg,
        dice: z
          .array(die)
          .length(4)
          .optional()
          .describe('Four dice (1-6) to rank as a what-if roll instead of the position on the table.'),
      }),
    },
    async ({ table_id, dice }) => {
      const { rec, gd, me } = await readTable(client, table_id);
      const ranked = isRanked(rec);
      const advice = adviseCantStop(gd, me, dice ? { dice } : {});
      const url = tableUrl(rec);
      return bgaResult({
        table_id: String(table_id),
        ranked: ranked ?? 'unknown',
        ...(url ? { url } : {}),
        warning: ranked === false ? RANKED_WARNING : `${rankedNote(ranked)} ${RANKED_WARNING}`,
        ...advice,
      });
    },
  );

  server.registerTool(
    'bga_cantstop_choose_dice',
    {
      title: "Can't Stop: choose dice",
      description:
        "Play your Can't Stop dice choice at a Board Game Arena table (state diceChoice): one of the pairings " +
        'BGA offers, by `combo_id` (0-2) and `combo_side` (0 or 1). A pairing that moves both columns is one ' +
        'choice sent as side 0; otherwise each side is its own choice. bga_cantstop_advise lists and ranks them. ' +
        `The preview names the columns and says whether the table is ranked. ${RANKED_WARNING} ${GATE}`,
      annotations: moveAnnotations("Can't Stop: choose dice"),
      _meta: bgaMeta('change', { aliases: ["can't stop move", 'choose dice', 'pick dice pair'] }),
      inputSchema: z.object({
        table_id: tableIdArg,
        combo_id: z.coerce.number().int().min(0).max(2).describe('The pairing, 0-2, in BGA\'s order.'),
        combo_side: z.coerce
          .number()
          .int()
          .min(0)
          .max(1)
          .optional()
          .describe('Which sum of the pairing, 0 or 1 (default 0; must be 0 when the pairing moves both).'),
        confirmToken: confirmTokenParam,
      }),
    },
    async ({ table_id, combo_id, combo_side, confirmToken }, ctx) => {
      const plan = await readForMove(client, table_id, 'diceChoice');
      const gsArgs = asRec(asRec(plan.gd.gamestate).args);
      const offered = optionsFromPossibleMoves(gsArgs.possibleMoves);
      const side = (combo_side ?? 0) as 0 | 1;
      const pairing = offered.filter((o) => o.combo_id === combo_id);
      if (pairing.some((o) => o.both) && side === 1) {
        throw new McpToolError(`Pairing ${combo_id} moves both columns: send it as combo_side 0.`, {});
      }
      const choice = pairing.find((o) => o.combo_side === side);
      if (!choice) {
        const list = offered.map((o) => `${o.combo_id}/${o.combo_side} → ${o.columns.join('+')}`).join(', ');
        throw new McpToolError(`Pairing ${combo_id} side ${side} is not one of BGA's choices (${list || 'none'}).`, {
          
        });
      }
      const label =
        choice.columns.length === 2
          ? choice.columns[0] === choice.columns[1]
            ? `Progress twice on ${choice.columns[0]}`
            : `Progress on ${choice.columns[0]} and ${choice.columns[1]}`
          : `Progress on ${choice.columns[0]}`;
      return gatedMove(client, ctx, {
        tool: 'bga_cantstop_choose_dice',
        action: 'actDiceChoice',
        summary: `${label} at Can't Stop table ${plan.ref.tableId}`,
        plan,
        gameArgs: { combo_id, combo_side: side },
        preview: {
          move: label,
          columns: choice.columns,
          ...(Array.isArray(gsArgs.dice) ? { dice: gsArgs.dice } : {}),
        },
        args: { table_id, combo_id, combo_side: side },
        confirmToken,
      });
    },
  );

  server.registerTool(
    'bga_cantstop_continue',
    {
      title: "Can't Stop: continue or stop",
      description:
        "Decide your Can't Stop turn at a Board Game Arena table (state continueChoice): `continue` rolls again " +
        '(a bust loses this turn\'s progress), `stop` saves the climbers\' progress and ends your turn. The ' +
        'preview shows the exact chance the next roll busts and says whether the table is ranked; ' +
        `bga_cantstop_advise recommends one. ${RANKED_WARNING} ${GATE}`,
      annotations: moveAnnotations("Can't Stop: continue or stop"),
      _meta: bgaMeta('change', { aliases: ["can't stop roll again", 'stop and save', 'keep rolling'] }),
      inputSchema: z.object({
        table_id: tableIdArg,
        choice: z.enum(['continue', 'stop']).describe('"continue" to roll again, "stop" to save and end the turn.'),
        confirmToken: confirmTokenParam,
      }),
    },
    async ({ table_id, choice, confirmToken }, ctx) => {
      const plan = await readForMove(client, table_id, 'continueChoice');
      const go = choice === 'continue';
      const bust = bustProbability(normalizeBoard(plan.gd, plan.me).turn);
      const label = go ? 'Roll again (continue)' : 'Stop and save this turn\'s progress';
      return gatedMove(client, ctx, {
        tool: 'bga_cantstop_continue',
        action: 'actContinueChoice',
        summary: `${label} at Can't Stop table ${plan.ref.tableId}`,
        plan,
        gameArgs: { continue: go },
        preview: {
          move: label,
          bust_chance_next_roll: `${(bust.probability * 100).toFixed(1)}% (${bust.bust_rolls} of ${bust.rolls} rolls)`,
        },
        args: { table_id, choice },
        confirmToken,
      });
    },
  );

  server.registerTool(
    'bga_cantstop_confirm_bust',
    {
      title: "Can't Stop: confirm a bust",
      description:
        "Confirm a bust in Can't Stop at a Board Game Arena table (state failConfirm): no dice pairing can move a " +
        'climber, so this turn\'s progress is lost and play passes on. The preview says whether the table is ' +
        `ranked. ${RANKED_WARNING} ${GATE}`,
      annotations: moveAnnotations("Can't Stop: confirm a bust"),
      _meta: bgaMeta('change', { aliases: ["can't stop bust", 'confirm bust'] }),
      inputSchema: z.object({
        table_id: tableIdArg,
        confirmToken: confirmTokenParam,
      }),
    },
    async ({ table_id, confirmToken }, ctx) => {
      const plan = await readForMove(client, table_id, 'failConfirm');
      const dice = asRec(asRec(plan.gd.gamestate).args).dice;
      return gatedMove(client, ctx, {
        tool: 'bga_cantstop_confirm_bust',
        action: 'actFailConfirm',
        summary: `Confirm the bust at Can't Stop table ${plan.ref.tableId} (this turn's progress is lost)`,
        plan,
        gameArgs: {},
        preview: { move: 'Confirm the bust: this turn\'s progress is lost', ...(Array.isArray(dice) ? { dice } : {}) },
        args: { table_id },
        confirmToken,
      });
    },
  );
}
