// Downforce: confirm-gated moves for the endpoints the game's BGA client bundle
// calls — placeAuction {card}, passAuction {}, placeSpeedCard {card_id}, moveCar
// {color, destination, use_best?}, declineMovement {}, keepPower {power},
// jokerColorchosen {color}, betColorchosen {color}, colorToRemoveChosen {color},
// movementOrderChosen {order}. A whole two-seat hot-seat race (2026-12-01)
// verified placeAuction, passAuction, placeSpeedCard, moveCar, jokerColorchosen
// and betColorchosen; the rest keep the caveat. A speed card is named by its
// `type_arg` (the key of `speed_cards`), NOT its card id: BGA refuses the card id.

import {
  FRAMEWORK_DERIVED,
  GATE,
  McpToolError,
  RANKED_WARNING,
  definePlugin,
  defineTool,
  phpAssoc,
  refuseIfNotMyTurn,
  stateNote,
  tableIdArg,
  z,
  type QueryValue,
  type ToolKit,
} from '../plugin-sdk.js';

type Rec = Record<string, unknown>;

/** A value passed to BGA exactly as given (from the game's client, not a live capture). */
const rawArg = (what: string) => z.union([z.number(), z.string().min(1).max(100)]).describe(what);

const VERIFIED = 'Live-verified by a whole hot-seat race (2026-12-01).';

const description = (what: string, verified: boolean | string) =>
  `${what} Ids are passed exactly as BGA's client sends them — read them from bga_get_game_state. ` +
  `${verified === true ? VERIFIED : verified === false ? FRAMEWORK_DERIVED : `${verified} ${FRAMEWORK_DERIVED}`} ` +
  `The preview says whether the table is ranked. ${RANKED_WARNING} ${GATE}`;

const CARD_NOTE =
  'A speed card is named by its `type_arg` in gamedatas `hand` (also the key of `speed_cards`, which lists the ' +
  'card\'s [spaces, colour] moves), not by its card id.';

/** The endpoint and its one argument for each bga_downforce_choose choice. */
const CHOICES = {
  power: { action: 'keepPower', key: 'power', label: 'Keep power' },
  joker_color: { action: 'jokerColorchosen', key: 'color', label: 'Joker colour' },
  bet_color: { action: 'betColorchosen', key: 'color', label: 'Bet on colour' },
  color_to_remove: { action: 'colorToRemoveChosen', key: 'color', label: 'Colour to remove' },
  movement_order: { action: 'movementOrderChosen', key: 'order', label: 'Movement order' },
} as const;

async function send(
  kit: ToolKit,
  o: { table_id: number; action: string; label: string; gameArgs: Record<string, QueryValue>; args: Rec; confirmToken: string | undefined },
) {
  const p = await kit.read(o.table_id);
  refuseIfNotMyTurn(p, 'bga_list_tables shows which tables are waiting on you.');
  return kit.send({
    action: o.action,
    summary: `${o.label} at Downforce table ${p.ref.tableId}`,
    plan: p,
    gameArgs: o.gameArgs,
    preview: { move: o.label, game_action: o.action, ...o.gameArgs, ...stateNote(p) },
    args: o.args,
    confirmToken: o.confirmToken,
  });
}

export default definePlugin({
  apiVersion: 1,
  game: 'downforce',
  label: 'Downforce',
  actions: [
    { name: 'placeAuction', args: { card: 'the speed card\'s type_arg (the key of speed_cards), not its card id' }, verified: true, tool: 'bga_downforce_bid' },
    { name: 'passAuction', args: {}, verified: true, tool: 'bga_downforce_bid' },
    { name: 'placeSpeedCard', args: { card_id: 'the speed card\'s type_arg (the key of speed_cards), not its card id' }, verified: true, tool: 'bga_downforce_play_speed_card' },
    {
      name: 'moveCar',
      args: { color: 'the car\'s colour', destination: 'the space to move to', use_best: 'optional' },
      verified: true,
      tool: 'bga_downforce_move_car',
    },
    { name: 'declineMovement', args: {}, verified: false, tool: 'bga_downforce_decline_move' },
    { name: 'keepPower', args: { power: 'the power to keep' }, verified: false, tool: 'bga_downforce_choose' },
    { name: 'jokerColorchosen', args: { color: 'a colour' }, verified: true, tool: 'bga_downforce_choose' },
    { name: 'betColorchosen', args: { color: 'a colour' }, verified: true, tool: 'bga_downforce_choose' },
    { name: 'colorToRemoveChosen', args: { color: 'a colour' }, verified: false, tool: 'bga_downforce_choose' },
    { name: 'movementOrderChosen', args: { order: 'e.g. inverse' }, verified: false, tool: 'bga_downforce_choose' },
  ],
  notes: [
    'Speed cards are named by type_arg, not card id: hand is {<card id>: {id, type_arg}}, speed_cards is keyed by type_arg ([[spaces, colour], …]). The card id is refused ("not in your hand").',
  ],
  // The viewer's speed cards by the name the actions take (type_arg), with what each moves.
  position: (gd) => {
    const cards = phpAssoc(gd.speed_cards);
    return {
      hand: Object.values(phpAssoc(gd.hand)).map((c) => {
        const type = String((c as Rec).type_arg);
        return { type_arg: type, card_id: String((c as Rec).id), moves: cards[type] };
      }),
    };
  },
  tools: [
    defineTool({
      name: 'bga_downforce_bid',
      title: 'Downforce: bid or pass',
      kind: 'move',
      description: description(
        'Bid in a Downforce car auction at a Board Game Arena table with a speed card (`card`, action ' +
          'placeAuction) or pass (`pass: true`, action passAuction). Give exactly one. ' + CARD_NOTE,
        true,
      ),
      aliases: ['downforce bid', 'downforce auction', 'pass auction'],
      input: {
        table_id: tableIdArg,
        card: rawArg('The speed card to bid with: its `type_arg` from gamedatas `hand`, not its card id.').optional(),
        pass: z.boolean().optional().describe('true to pass in this auction instead of bidding.'),
      },
      handler: async ({ table_id, card, pass, confirmToken }, kit) => {
        if ((card === undefined) === (pass !== true)) {
          throw new McpToolError('Give exactly one of `card` (to bid) or `pass: true`.', {});
        }
        const bid = card !== undefined;
        return send(kit, {
          table_id,
          action: bid ? 'placeAuction' : 'passAuction',
          label: bid ? `Bid card ${card}` : 'Pass in the auction',
          gameArgs: bid ? { card } : {},
          args: { table_id, ...(bid ? { card } : { pass: true }) },
          confirmToken,
        });
      },
    }),

    defineTool({
      name: 'bga_downforce_play_speed_card',
      title: 'Downforce: play a speed card',
      kind: 'move',
      description: description(`Play a speed card in Downforce at a Board Game Arena table (action placeSpeedCard). ${CARD_NOTE}`, true),
      aliases: ['downforce play card', 'speed card'],
      input: {
        table_id: tableIdArg,
        card_id: rawArg('The speed card: its `type_arg` from gamedatas `hand`, not its card id.'),
      },
      handler: ({ table_id, card_id, confirmToken }, kit) =>
        send(kit, {
          table_id,
          action: 'placeSpeedCard',
          label: `Play speed card ${card_id}`,
          gameArgs: { card_id },
          args: { table_id, card_id },
          confirmToken,
        }),
    }),

    defineTool({
      name: 'bga_downforce_move_car',
      title: 'Downforce: move a car',
      kind: 'move',
      description: description(
        'Move a car in Downforce at a Board Game Arena table (action moveCar): the car\'s `color` and the ' +
          '`destination` space; `use_best` is sent only when given. The state\'s args list `color`, `speed` and ' +
          '`paths` (each a list of spaces): the destination is the last space of one path.',
        true,
      ),
      aliases: ['downforce move', 'move car'],
      input: {
        table_id: tableIdArg,
        color: rawArg('The car\'s colour, as BGA\'s client sends it.'),
        destination: rawArg('The destination space, as BGA\'s client sends it.'),
        use_best: z.boolean().optional().describe('BGA client flag `use_best`; sent only when given.'),
      },
      handler: ({ table_id, color, destination, use_best, confirmToken }, kit) =>
        send(kit, {
          table_id,
          action: 'moveCar',
          label: `Move the ${color} car to ${destination}`,
          gameArgs: { color, destination, ...(use_best !== undefined ? { use_best } : {}) },
          args: { table_id, color, destination, ...(use_best !== undefined ? { use_best } : {}) },
          confirmToken,
        }),
    }),

    defineTool({
      name: 'bga_downforce_decline_move',
      title: 'Downforce: decline a movement',
      kind: 'move',
      description: description('Decline a movement in Downforce at a Board Game Arena table (action declineMovement).', false),
      aliases: ['downforce decline', 'skip movement'],
      input: { table_id: tableIdArg },
      handler: ({ table_id, confirmToken }, kit) =>
        send(kit, {
          table_id,
          action: 'declineMovement',
          label: 'Decline the movement',
          gameArgs: {},
          args: { table_id },
          confirmToken,
        }),
    }),

    defineTool({
      name: 'bga_downforce_choose',
      title: 'Downforce: make a choice',
      kind: 'move',
      description: description(
        'Answer a Downforce choice at a Board Game Arena table: `power` keeps a power (keepPower {power}), ' +
          '`joker_color` (jokerColorchosen {color}), `bet_color` (betColorchosen {color}), `color_to_remove` ' +
          '(colorToRemoveChosen {color}), `movement_order` (movementOrderChosen {order}, e.g. "inverse"). ' +
          '`value` is sent as that one argument.',
        'The joker_color and bet_color choices are live-verified (a whole hot-seat race, 2026-12-01); for power, ' +
          'color_to_remove and movement_order:',
      ),
      aliases: ['downforce bet', 'downforce power', 'downforce color'],
      input: {
        table_id: tableIdArg,
        choice: z
          .enum(['power', 'joker_color', 'bet_color', 'color_to_remove', 'movement_order'])
          .describe('Which choice BGA is asking for.'),
        value: rawArg('The answer, as BGA\'s client sends it (a power, a colour, or an order such as "inverse").'),
      },
      handler: ({ table_id, choice, value, confirmToken }, kit) => {
        const c = CHOICES[choice];
        return send(kit, {
          table_id,
          action: c.action,
          label: `${c.label}: ${value}`,
          gameArgs: { [c.key]: value },
          args: { table_id, choice, value },
          confirmToken,
        });
      },
    }),
  ],
});
