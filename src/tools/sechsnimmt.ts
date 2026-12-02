// 6 nimmt! tools (BGA game `sechsnimmt`): a pure-maths advisor, two confirm-gated
// moves and an autoplay move that reads the table and hand from gamedatas.
//
// From the game's BGA client bundle and a live hot-seat table (2026-12-01):
// - `table`: the four rows, `{<row 1-4>: [card…]}`; a row's cards are ordered by
//   `location_arg`. `hand`: the viewer's cards, `{<card id>: {id, type_arg}}`;
//   `type_arg` is the card's number (1-104). `professional` > 1 is the variant
//   where a card may go on either end of a row.
// - `actCardSelect {card_id}` (state cardSelect, everyone at once) takes the card
//   ID, not its number. `actTakeRow {row_id}` (state takeRow: your card is below
//   every row) and `actRowSelect {row_id}` (state rowSelect, the professional
//   variant) take the row, 1-4.
// The hand is private: a hot-seat seat's is only in the table read as that seat,
// which readGameTable (./moves.ts) does.
//
// A whole two-seat hot-seat game (2026-12-01, 135 moves through
// bga_sechsnimmt_play_recommended) verified actCardSelect and actTakeRow.
// actRowSelect (professional variant) is still unseen.

import { McpToolError, confirmTokenParam, minifiedResult, toolAnnotations } from '@chrischall/mcp-utils';
import type { McpServer, ServerContext } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { phpAssoc, type BgaClient, type QueryValue } from '../client.js';
import { SechsnimmtInputError, adviseSechsnimmt, cheapestRow } from '../games/sechsnimmt.js';
import { isRanked, stateName } from '../tables.js';
import { RANKED_WARNING } from '../view.js';
import { bgaMeta } from './hints.js';
import { tableIdArg } from './common.js';
import {
  FRAMEWORK_DERIVED,
  GATE,
  asRec,
  gatedMove,
  moveAnnotations,
  readGameTable,
  refuseIfNotMyTurn,
  stateNote,
  type MovePlan,
} from './moves.js';

const GAME = { name: 'sechsnimmt', label: '6 nimmt!' };

const cardNo = z.coerce.number().int().min(1).max(104);

export interface SechsnimmtPosition {
  /** The four rows, oldest card first. */
  rows: number[][];
  /** The viewer's hand, ascending, with each card's id (what actCardSelect sends). */
  hand: Array<{ card: number; id: string }>;
  players: number;
  /** The professional variant (a card may go on either end of a row): not modelled by the advisor. */
  professional: boolean;
}

export function sechsnimmtPosition(gd: Record<string, unknown>): SechsnimmtPosition {
  const rows = [1, 2, 3, 4].map((n) => {
    // PHP sends rows 1-4 as a map keyed 1-4, or, keyed 0-3, as a list.
    const raw = Array.isArray(gd.table) ? (gd.table as unknown[])[n - 1] : asRec(gd.table)[String(n)];
    const cards = Object.values(phpAssoc(raw)).map(asRec);
    return cards
      .sort((a, b) => Number(a.location_arg) - Number(b.location_arg))
      .map((c) => Number(c.type_arg))
      .filter((c) => Number.isInteger(c));
  });
  const hand = Object.values(phpAssoc(gd.hand))
    .map(asRec)
    .map((c) => ({ card: Number(c.type_arg), id: String(c.id) }))
    .filter((c) => Number.isInteger(c.card))
    .sort((a, b) => a.card - b.card);
  return {
    rows,
    hand,
    players: Object.keys(phpAssoc(gd.players)).length,
    professional: Number(gd.professional) > 1,
  };
}

const VERIFIED = 'Live-verified by a whole hot-seat game (2026-12-01).';

export function registerSechsnimmtTools(server: McpServer, client: BgaClient): void {
  server.registerTool(
    'bga_sechsnimmt_advise',
    {
      title: '6 nimmt! advice',
      description:
        'Advise which card to play in 6 nimmt! (Category 5) — no table is read. Give your hand, the four rows on the ' +
        'table (each oldest card first) and the number of players; optionally the cards already played this round ' +
        '(`seen`). Every card is ranked by the bullheads it is expected to take this turn: certain when it would be ' +
        'a row\'s sixth card or is below every row (then it takes the cheapest row), otherwise the chance that ' +
        'enough opponent cards land in front of it, assuming each opponent plays a card not yet seen. Standard rules ' +
        `only (not the professional variant). ${RANKED_WARNING} Read-only; makes no request.`,
      annotations: toolAnnotations({ title: '6 nimmt! advice', readOnly: true, idempotent: true, openWorld: false }),
      _meta: bgaMeta('lookup', { aliases: ['6 nimmt', 'sechs nimmt', 'category 5', 'which card to play'] }),
      inputSchema: z.object({
        hand: z.array(cardNo).min(1).max(10).describe('Your cards (1-104).'),
        rows: z.array(z.array(cardNo).min(1).max(5)).length(4).describe('The four rows on the table, each oldest card first.'),
        players: z.coerce.number().int().min(2).max(10).describe('Players at the table, you included.'),
        seen: z.array(cardNo).max(104).optional().describe('Cards already played and gone from the table this round.'),
      }),
    },
    async (input) => {
      try {
        return minifiedResult({ ...adviseSechsnimmt(input), warning: RANKED_WARNING });
      } catch (e) {
        if (e instanceof SechsnimmtInputError) throw new McpToolError(e.message, {});
        throw e;
      }
    },
  );

  const send = (
    ctx: ServerContext,
    p: MovePlan,
    o: { tool: string; action: string; label: string; gameArgs: Record<string, QueryValue>; preview?: Record<string, unknown>; args: Record<string, unknown>; confirmToken: string | undefined; verified: boolean; next: string },
  ) =>
    gatedMove(client, ctx, {
      tool: o.tool,
      gameLabel: GAME.label,
      action: o.action,
      summary: `${o.label} at 6 nimmt! table ${p.ref.tableId}`,
      plan: p,
      gameArgs: o.gameArgs,
      preview: { move: o.label, game_action: o.action, ...o.gameArgs, ...(o.preview ?? {}), ...stateNote(p) },
      args: o.args,
      confirmToken: o.confirmToken,
      verified: o.verified,
      next: o.next,
    });

  const description = (what: string, verified: string) =>
    `${what} ${verified} The preview says whether the table is ranked. ${RANKED_WARNING} ${GATE}`;

  const rowAction = (p: MovePlan, tableId: number) => {
    const state = stateName(p.gd);
    if (state === 'takeRow') return 'actTakeRow';
    if (state === 'rowSelect') return 'actRowSelect';
    throw new McpToolError(`Table ${tableId} is in state ${state ?? 'unknown'}: no row is to be chosen now.`, {
      hint: 'bga_get_game_state shows the state.',
    });
  };

  server.registerTool(
    'bga_sechsnimmt_play_card',
    {
      title: '6 nimmt!: play a card',
      description: description(
        'Choose the card to play this turn in 6 nimmt! at a Board Game Arena table (action actCardSelect). Give the ' +
          'card\'s number; the tool sends its card id from your hand. bga_sechsnimmt_advise ranks your hand.',
        VERIFIED,
      ),
      annotations: moveAnnotations('6 nimmt!: play a card'),
      _meta: bgaMeta('change', { aliases: ['6 nimmt play card', 'play a card'] }),
      inputSchema: z.object({ table_id: tableIdArg, card: cardNo.describe('The card\'s number (1-104).'), confirmToken: confirmTokenParam }),
    },
    async ({ table_id, card, confirmToken }, ctx) => {
      const p = await readGameTable(client, table_id, GAME);
      refuseIfNotMyTurn(p, 'bga_list_tables shows which tables are waiting on you.');
      const mine = sechsnimmtPosition(p.gd).hand.find((c) => c.card === card);
      if (!mine) throw new McpToolError(`Card ${card} is not in the hand at table ${table_id}.`, { hint: 'bga_get_game_state shows the hand.' });
      return send(ctx, p, {
        tool: 'bga_sechsnimmt_play_card',
        action: 'actCardSelect',
        label: `Play card ${card}`,
        gameArgs: { card_id: mine.id },
        args: { table_id, card },
        confirmToken,
        verified: true,
        next: 'Read the new position with bga_get_game_state.',
      });
    },
  );

  server.registerTool(
    'bga_sechsnimmt_take_row',
    {
      title: '6 nimmt!: take a row',
      description: description(
        'Choose a row (1-4) in 6 nimmt! at a Board Game Arena table: the row to take when your card is below every ' +
          'row (action actTakeRow), or, in the professional variant, the row to place your card on (actRowSelect). ' +
          'The state decides which is sent.',
        `actTakeRow is live-verified (a whole hot-seat game, 2026-12-01); for actRowSelect: ${FRAMEWORK_DERIVED}`,
      ),
      annotations: moveAnnotations('6 nimmt!: take a row'),
      _meta: bgaMeta('change', { aliases: ['6 nimmt take row', 'choose a row'] }),
      inputSchema: z.object({
        table_id: tableIdArg,
        row: z.coerce.number().int().min(1).max(4).describe('The row, 1-4 from the top.'),
        confirmToken: confirmTokenParam,
      }),
    },
    async ({ table_id, row, confirmToken }, ctx) => {
      const p = await readGameTable(client, table_id, GAME);
      refuseIfNotMyTurn(p, 'bga_list_tables shows which tables are waiting on you.');
      const action = rowAction(p, table_id);
      return send(ctx, p, {
        tool: 'bga_sechsnimmt_take_row',
        action,
        label: action === 'actTakeRow' ? `Take row ${row}` : `Place the card on row ${row}`,
        gameArgs: { row_id: row },
        args: { table_id, row },
        confirmToken,
        verified: action === 'actTakeRow',
        next: 'Read the new position with bga_get_game_state.',
      });
    },
  );

  server.registerTool(
    'bga_sechsnimmt_play_recommended',
    {
      title: '6 nimmt!: play the recommended move',
      description:
        'Play the advisor\'s move for whatever 6 nimmt! decision is pending at a Board Game Arena table: the card ' +
        'expected to take the fewest bullheads, or, when your card is below every row, the cheapest row. The rows ' +
        'and your hand are read from the table. Plays your seat or, at a hot-seat table, the hot-seat seat still to ' +
        'act (from its own hand). Loop bga_wait_for_turn and this to play a whole game. Standard rules only: the ' +
        'professional variant\'s row choice is refused. REFUSED on ranked tables (and when the ranked flag is ' +
        `unknown): autoplay is only for friendly / unranked tables. ${RANKED_WARNING} ${GATE}`,
      annotations: moveAnnotations('6 nimmt!: play the recommended move'),
      _meta: bgaMeta('change', { aliases: ['play my 6 nimmt turn', '6 nimmt autoplay', 'play 6 nimmt for me'] }),
      inputSchema: z.object({ table_id: tableIdArg, confirmToken: confirmTokenParam }),
    },
    async ({ table_id, confirmToken }, ctx) => {
      const p = await readGameTable(client, table_id, GAME);
      const ranked = isRanked(p.rec);
      if (ranked !== false) {
        throw new McpToolError(
          `Table ${table_id} is ${ranked ? 'RANKED' : 'not known to be unranked'}: autoplay is refused there, because a ` +
            'program playing for you in ranked games breaks Board Game Arena\'s rules.',
          { hint: 'Use a friendly / unranked table, or decide the move yourself with bga_sechsnimmt_advise.' },
        );
      }
      refuseIfNotMyTurn(p, 'bga_wait_for_turn waits until it is.');
      const pos = sechsnimmtPosition(p.gd);
      const state = stateName(p.gd) ?? 'unknown';
      const common = { tool: 'bga_sechsnimmt_play_recommended', args: { table_id }, confirmToken, next: 'bga_wait_for_turn, then this tool again.' };

      if (state === 'cardSelect') {
        if (pos.hand.length === 0) {
          throw new McpToolError(`Table ${table_id} shows no hand to play from.`, { hint: 'Read the table with bga_get_game_state.' });
        }
        const a = adviseSechsnimmt({ hand: pos.hand.map((c) => c.card), rows: pos.rows, players: Math.max(2, pos.players) });
        const id = pos.hand.find((c) => c.card === a.best.card)!.id;
        return send(ctx, p, {
          ...common,
          action: 'actCardSelect',
          label: `Play card ${a.best.card}`,
          gameArgs: { card_id: id },
          preview: { why: a.recommendation, rows: pos.rows, ...(pos.professional ? { note: 'Professional variant: the advice assumes standard rules.' } : {}) },
          verified: true,
        });
      }
      if (state === 'takeRow') {
        const r = cheapestRow(pos.rows);
        return send(ctx, p, {
          ...common,
          action: 'actTakeRow',
          label: `Take row ${r.row}`,
          gameArgs: { row_id: r.row },
          preview: { why: `Row ${r.row} has the fewest bullheads (${r.heads}).`, rows: pos.rows },
          verified: true,
        });
      }
      if (state === 'rowSelect') {
        throw new McpToolError(
          `Table ${table_id} plays the professional variant and asks which end of a row to place on: the advisor does not model it.`,
          { hint: 'Choose with bga_sechsnimmt_take_row.' },
        );
      }
      throw new McpToolError(`Table ${table_id} is in state ${state}: there is no 6 nimmt! decision to play.`, {
        hint: 'bga_wait_for_turn waits until there is.',
      });
    },
  );
}
