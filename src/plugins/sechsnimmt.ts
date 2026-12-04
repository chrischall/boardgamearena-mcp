// 6 nimmt! (BGA game `sechsnimmt`): a pure-maths advisor, two confirm-gated moves
// and autoplay that reads the table and hand from gamedatas.
//
// From the game's BGA client bundle and a live hot-seat table (2026-12-01):
// - `table`: the four rows, `{<row 1-4>: [card…]}`, ordered by `location_arg`.
//   `hand`: the viewer's cards, `{<card id>: {id, type_arg}}`; `type_arg` is the
//   card's number (1-104). `professional` > 1 is the either-end variant.
// - `actCardSelect {card_id}` takes the card ID, not its number. `actTakeRow
//   {row_id}` (your card is below every row) and `actRowSelect {row_id}`
//   (professional variant) take the row, 1-4.
// The hand is private: a hot-seat seat's is only in the table read as that seat,
// which kit.read does. A whole hot-seat game verified actCardSelect and
// actTakeRow; actRowSelect is still unseen.

import {
  FRAMEWORK_DERIVED,
  GATE,
  McpToolError,
  RANKED_RULE,
  RANKED_WARNING,
  definePlugin,
  defineTool,
  minifiedResult,
  refuseIfNotMyTurn,
  stateName,
  stateNote,
  tableIdArg,
  z,
  type MovePlan,
  type PlayContext,
  type QueryValue,
  type Recommendation,
  type ToolKit,
} from '../plugin-sdk.js';
import { SechsnimmtInputError, adviseSechsnimmt, cheapestRow, sechsnimmtPosition } from '../games/sechsnimmt.js';

function recommend(c: PlayContext): Recommendation {
  const pos = sechsnimmtPosition(c.gd);
  const state = stateName(c.gd) ?? 'unknown';
  if (state === 'cardSelect') {
    if (pos.hand.length === 0) {
      throw new McpToolError(`Table ${c.tableId} shows no hand to play from.`, { hint: 'Read the table with bga_get_game_state.' });
    }
    const a = adviseSechsnimmt({ hand: pos.hand.map((h) => h.card), rows: pos.rows, players: Math.max(2, pos.players) });
    const id = pos.hand.find((h) => h.card === a.best.card)!.id;
    return {
      action: 'actCardSelect',
      args: { card_id: id },
      label: `Play card ${a.best.card}`,
      why: a.recommendation,
      preview: { rows: pos.rows, ...(pos.professional ? { note: 'Professional variant: the advice assumes standard rules.' } : {}) },
    };
  }
  if (state === 'takeRow') {
    const r = cheapestRow(pos.rows);
    return { action: 'actTakeRow', args: { row_id: r.row }, label: `Take row ${r.row}`, why: `Row ${r.row} has the fewest bullheads (${r.heads}).`, preview: { rows: pos.rows } };
  }
  if (state === 'rowSelect') {
    throw new McpToolError(
      `Table ${c.tableId} plays the professional variant and asks which end of a row to place on: the advisor does not model it.`,
      { hint: 'Choose with bga_sechsnimmt_take_row.' },
    );
  }
  throw new McpToolError(`Table ${c.tableId} is in state ${state}: there is no 6 nimmt! decision to play.`, {
    hint: 'bga_wait_for_turn waits until there is.',
  });
}

const cardNo = z.coerce.number().int().min(1).max(104);

const VERIFIED = 'Live-verified by a whole hot-seat game (2026-12-01).';

const description = (what: string, verified: string) =>
  `${what} ${verified} The preview says whether the table is ranked. ${RANKED_WARNING} ${GATE}`;

const send = (
  kit: ToolKit,
  p: MovePlan,
  o: { action: string; label: string; gameArgs: Record<string, QueryValue>; args: Record<string, unknown>; confirmToken: string | undefined },
) =>
  kit.send({
    action: o.action,
    summary: `${o.label} at 6 nimmt! table ${p.ref.tableId}`,
    plan: p,
    gameArgs: o.gameArgs,
    preview: { move: o.label, game_action: o.action, ...o.gameArgs, ...stateNote(p) },
    args: o.args,
    confirmToken: o.confirmToken,
  });

const rowAction = (p: MovePlan, tableId: number) => {
  const state = stateName(p.gd);
  if (state === 'takeRow') return 'actTakeRow';
  if (state === 'rowSelect') return 'actRowSelect';
  throw new McpToolError(`Table ${tableId} is in state ${state ?? 'unknown'}: no row is to be chosen now.`, {
    hint: 'bga_get_game_state shows the state.',
  });
};

export default definePlugin({
  apiVersion: 1,
  game: 'sechsnimmt',
  label: '6 nimmt!',
  actions: [
    {
      name: 'actCardSelect',
      args: { card_id: 'the card\'s id (the key in hand), not its number (type_arg)' },
      verified: true,
      tool: 'bga_sechsnimmt_play_card',
      states: ['cardSelect'],
    },
    { name: 'actTakeRow', args: { row_id: 'the row, 1-4' }, verified: true, tool: 'bga_sechsnimmt_take_row', states: ['takeRow'] },
    { name: 'actRowSelect', args: { row_id: 'the row, 1-4' }, verified: false, tool: 'bga_sechsnimmt_take_row', states: ['rowSelect'] },
  ],
  notes: [
    'table holds the four rows ({<row 1-4>: [card]}, ordered by location_arg); hand is the viewer\'s cards ({<card id>: {id, type_arg = number}}).',
    'Hands are private: a hot-seat seat\'s hand is only in the table read as that seat.',
    'professional > 1 is the variant where a card may go on either end of a row (not modelled by the advisor).',
  ],
  position: (gd) => sechsnimmtPosition(gd),
  recommend,
  tools: [
    defineTool({
      name: 'bga_sechsnimmt_advise',
      title: '6 nimmt! advice',
      kind: 'calc',
      description:
        'Advise which card to play in 6 nimmt! (Category 5) — no table is read. Give your hand, the four rows on the ' +
        'table (each oldest card first) and the number of players; optionally the cards already played this round ' +
        '(`seen`). Every card is ranked by the bullheads it is expected to take this turn: certain when it would be ' +
        'a row\'s sixth card or is below every row (then it takes the cheapest row), otherwise the chance that ' +
        'enough opponent cards land in front of it, assuming each opponent plays a card not yet seen. Standard rules ' +
        `only (not the professional variant). ${RANKED_WARNING} Read-only; makes no request.`,
      aliases: ['6 nimmt', 'sechs nimmt', 'category 5', 'which card to play'],
      input: {
        hand: z.array(cardNo).min(1).max(10).describe('Your cards (1-104).'),
        rows: z.array(z.array(cardNo).min(1).max(5)).length(4).describe('The four rows on the table, each oldest card first.'),
        players: z.coerce.number().int().min(2).max(10).describe('Players at the table, you included.'),
        seen: z.array(cardNo).max(104).optional().describe('Cards already played and gone from the table this round.'),
      },
      handler: (input) => {
        try {
          return minifiedResult({ ...adviseSechsnimmt(input), warning: RANKED_RULE });
        } catch (e) {
          if (e instanceof SechsnimmtInputError) throw new McpToolError(e.message, {});
          throw e;
        }
      },
    }),

    defineTool({
      name: 'bga_sechsnimmt_play_card',
      title: '6 nimmt!: play a card',
      kind: 'move',
      description: description(
        'Choose the card to play this turn in 6 nimmt! at a Board Game Arena table (action actCardSelect). Give the ' +
          'card\'s number; the tool sends its card id from your hand. bga_sechsnimmt_advise ranks your hand.',
        VERIFIED,
      ),
      aliases: ['6 nimmt play card', 'play a card'],
      input: { table_id: tableIdArg, card: cardNo.describe('The card\'s number (1-104).') },
      handler: async ({ table_id, card, confirmToken }, kit) => {
        const p = await kit.read(table_id);
        refuseIfNotMyTurn(p, 'bga_list_tables shows which tables are waiting on you.');
        const mine = sechsnimmtPosition(p.gd).hand.find((c) => c.card === card);
        if (!mine) throw new McpToolError(`Card ${card} is not in the hand at table ${table_id}.`, { hint: 'bga_get_game_state shows the hand.' });
        return send(kit, p, {
          action: 'actCardSelect',
          label: `Play card ${card}`,
          gameArgs: { card_id: mine.id },
          args: { table_id, card },
          confirmToken,
        });
      },
    }),

    defineTool({
      name: 'bga_sechsnimmt_take_row',
      title: '6 nimmt!: take a row',
      kind: 'move',
      description: description(
        'Choose a row (1-4) in 6 nimmt! at a Board Game Arena table: the row to take when your card is below every ' +
          'row (action actTakeRow), or, in the professional variant, the row to place your card on (actRowSelect). ' +
          'The state decides which is sent.',
        `actTakeRow is live-verified (a whole hot-seat game, 2026-12-01); for actRowSelect: ${FRAMEWORK_DERIVED}`,
      ),
      aliases: ['6 nimmt take row', 'choose a row'],
      input: { table_id: tableIdArg, row: z.coerce.number().int().min(1).max(4).describe('The row, 1-4 from the top.') },
      handler: async ({ table_id, row, confirmToken }, kit) => {
        const p = await kit.read(table_id);
        refuseIfNotMyTurn(p, 'bga_list_tables shows which tables are waiting on you.');
        const action = rowAction(p, table_id);
        return send(kit, p, {
          action,
          label: action === 'actTakeRow' ? `Take row ${row}` : `Place the card on row ${row}`,
          gameArgs: { row_id: row },
          args: { table_id, row },
          confirmToken,
        });
      },
    }),

    defineTool({
      name: 'bga_sechsnimmt_play_recommended',
      title: '6 nimmt!: play the recommended move',
      kind: 'move',
      description:
        'Play the advisor\'s move for whatever 6 nimmt! decision is pending at a Board Game Arena table: the card ' +
        'expected to take the fewest bullheads, or, when your card is below every row, the cheapest row. The rows ' +
        'and your hand are read from the table. Plays your seat or, at a hot-seat table, the hot-seat seat still to ' +
        'act (from its own hand). Loop bga_wait_for_turn and this to play a whole game. Standard rules only: the ' +
        'professional variant\'s row choice is refused. REFUSED on ranked tables (and when the ranked flag is ' +
        `unknown): autoplay is only for friendly / unranked tables. ${RANKED_WARNING} ${GATE}`,
      aliases: ['play my 6 nimmt turn', '6 nimmt autoplay', 'play 6 nimmt for me'],
      input: { table_id: tableIdArg },
      handler: ({ table_id, confirmToken }, kit) => kit.playRecommended(table_id, confirmToken),
    }),
  ],
});
