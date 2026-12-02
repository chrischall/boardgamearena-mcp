// Downforce tools: confirm-gated moves for the endpoints the game's BGA client
// bundle calls (docs/PLAN.md) — placeAuction {card}, passAuction {},
// placeSpeedCard {card_id}, moveCar {color, destination, use_best?},
// declineMovement {}, keepPower {power}, jokerColorchosen {color},
// betColorchosen {color}, colorToRemoveChosen {color},
// movementOrderChosen {order}.
//
// A whole two-seat hot-seat race (2026-12-01) verified placeAuction,
// passAuction, placeSpeedCard, moveCar, jokerColorchosen and betColorchosen.
// declineMovement, keepPower, colorToRemoveChosen and movementOrderChosen were
// not reached and keep the caveat. Ids are passed through raw; what gamedatas
// holds is in docs/BGA-API.md. A speed card is named by its `type_arg` (the key
// of `speed_cards`), NOT its card id: BGA refuses the card id. The action shape
// is the shared framework one in ./moves.ts.

import { McpToolError, confirmTokenParam } from '@chrischall/mcp-utils';
import type { McpServer, ServerContext } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { BgaClient, QueryValue } from '../client.js';
import { RANKED_WARNING } from '../view.js';
import { bgaMeta } from './hints.js';
import { tableIdArg } from './common.js';
import { FRAMEWORK_DERIVED, GATE, gatedMove, moveAnnotations, readGameTable, refuseIfNotMyTurn, stateNote } from './moves.js';

const GAME = { name: 'downforce', label: 'Downforce' };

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
  power: { action: 'keepPower', key: 'power', label: 'Keep power', verified: false },
  joker_color: { action: 'jokerColorchosen', key: 'color', label: 'Joker colour', verified: true },
  bet_color: { action: 'betColorchosen', key: 'color', label: 'Bet on colour', verified: true },
  color_to_remove: { action: 'colorToRemoveChosen', key: 'color', label: 'Colour to remove', verified: false },
  movement_order: { action: 'movementOrderChosen', key: 'order', label: 'Movement order', verified: false },
} as const;

export function registerDownforceTools(server: McpServer, client: BgaClient): void {
  const send = async (
    ctx: ServerContext,
    o: {
      tool: string;
      table_id: number;
      action: string;
      label: string;
      gameArgs: Record<string, QueryValue>;
      args: Record<string, unknown>;
      confirmToken: string | undefined;
      verified: boolean;
    },
  ) => {
    const p = await readGameTable(client, o.table_id, GAME);
    refuseIfNotMyTurn(p, 'bga_list_tables shows which tables are waiting on you.');
    return gatedMove(client, ctx, {
      tool: o.tool,
      gameLabel: GAME.label,
      action: o.action,
      summary: `${o.label} at Downforce table ${p.ref.tableId}`,
      plan: p,
      gameArgs: o.gameArgs,
      preview: { move: o.label, game_action: o.action, ...o.gameArgs, ...stateNote(p) },
      args: o.args,
      confirmToken: o.confirmToken,
      verified: o.verified,
      next: 'Read the new position with bga_get_game_state.',
    });
  };

  server.registerTool(
    'bga_downforce_bid',
    {
      title: 'Downforce: bid or pass',
      description: description(
        'Bid in a Downforce car auction at a Board Game Arena table with a speed card (`card`, action ' +
          'placeAuction) or pass (`pass: true`, action passAuction). Give exactly one. ' + CARD_NOTE,
        true,
      ),
      annotations: moveAnnotations('Downforce: bid or pass'),
      _meta: bgaMeta('change', { aliases: ['downforce bid', 'downforce auction', 'pass auction'] }),
      inputSchema: z.object({
        table_id: tableIdArg,
        card: rawArg('The speed card to bid with: its `type_arg` from gamedatas `hand`, not its card id.').optional(),
        pass: z.boolean().optional().describe('true to pass in this auction instead of bidding.'),
        confirmToken: confirmTokenParam,
      }),
    },
    async ({ table_id, card, pass, confirmToken }, ctx) => {
      if ((card === undefined) === (pass !== true)) {
        throw new McpToolError('Give exactly one of `card` (to bid) or `pass: true`.', {});
      }
      const bid = card !== undefined;
      return send(ctx, {
        tool: 'bga_downforce_bid',
        table_id,
        action: bid ? 'placeAuction' : 'passAuction',
        label: bid ? `Bid card ${card}` : 'Pass in the auction',
        gameArgs: bid ? { card } : {},
        args: { table_id, ...(bid ? { card } : { pass: true }) },
        confirmToken,
        verified: true,
      });
    },
  );

  server.registerTool(
    'bga_downforce_play_speed_card',
    {
      title: 'Downforce: play a speed card',
      description: description(`Play a speed card in Downforce at a Board Game Arena table (action placeSpeedCard). ${CARD_NOTE}`, true),
      annotations: moveAnnotations('Downforce: play a speed card'),
      _meta: bgaMeta('change', { aliases: ['downforce play card', 'speed card'] }),
      inputSchema: z.object({
        table_id: tableIdArg,
        card_id: rawArg('The speed card: its `type_arg` from gamedatas `hand`, not its card id.'),
        confirmToken: confirmTokenParam,
      }),
    },
    async ({ table_id, card_id, confirmToken }, ctx) =>
      send(ctx, {
        tool: 'bga_downforce_play_speed_card',
        table_id,
        action: 'placeSpeedCard',
        label: `Play speed card ${card_id}`,
        gameArgs: { card_id },
        args: { table_id, card_id },
        confirmToken,
        verified: true,
      }),
  );

  server.registerTool(
    'bga_downforce_move_car',
    {
      title: 'Downforce: move a car',
      description: description(
        'Move a car in Downforce at a Board Game Arena table (action moveCar): the car\'s `color` and the ' +
          '`destination` space; `use_best` is sent only when given. The state\'s args list `color`, `speed` and ' +
          '`paths` (each a list of spaces): the destination is the last space of one path.',
        true,
      ),
      annotations: moveAnnotations('Downforce: move a car'),
      _meta: bgaMeta('change', { aliases: ['downforce move', 'move car'] }),
      inputSchema: z.object({
        table_id: tableIdArg,
        color: rawArg('The car\'s colour, as BGA\'s client sends it.'),
        destination: rawArg('The destination space, as BGA\'s client sends it.'),
        use_best: z.boolean().optional().describe('BGA client flag `use_best`; sent only when given.'),
        confirmToken: confirmTokenParam,
      }),
    },
    async ({ table_id, color, destination, use_best, confirmToken }, ctx) =>
      send(ctx, {
        tool: 'bga_downforce_move_car',
        table_id,
        action: 'moveCar',
        label: `Move the ${color} car to ${destination}`,
        gameArgs: { color, destination, ...(use_best !== undefined ? { use_best } : {}) },
        args: { table_id, color, destination, ...(use_best !== undefined ? { use_best } : {}) },
        confirmToken,
        verified: true,
      }),
  );

  server.registerTool(
    'bga_downforce_decline_move',
    {
      title: 'Downforce: decline a movement',
      description: description('Decline a movement in Downforce at a Board Game Arena table (action declineMovement).', false),
      annotations: moveAnnotations('Downforce: decline a movement'),
      _meta: bgaMeta('change', { aliases: ['downforce decline', 'skip movement'] }),
      inputSchema: z.object({ table_id: tableIdArg, confirmToken: confirmTokenParam }),
    },
    async ({ table_id, confirmToken }, ctx) =>
      send(ctx, {
        tool: 'bga_downforce_decline_move',
        table_id,
        action: 'declineMovement',
        label: 'Decline the movement',
        gameArgs: {},
        args: { table_id },
        confirmToken,
        verified: false,
      }),
  );

  server.registerTool(
    'bga_downforce_choose',
    {
      title: 'Downforce: make a choice',
      description: description(
        'Answer a Downforce choice at a Board Game Arena table: `power` keeps a power (keepPower {power}), ' +
          '`joker_color` (jokerColorchosen {color}), `bet_color` (betColorchosen {color}), `color_to_remove` ' +
          '(colorToRemoveChosen {color}), `movement_order` (movementOrderChosen {order}, e.g. "inverse"). ' +
          '`value` is sent as that one argument.',
        'The joker_color and bet_color choices are live-verified (a whole hot-seat race, 2026-12-01); for power, ' +
          'color_to_remove and movement_order:',
      ),
      annotations: moveAnnotations('Downforce: make a choice'),
      _meta: bgaMeta('change', { aliases: ['downforce bet', 'downforce power', 'downforce color'] }),
      inputSchema: z.object({
        table_id: tableIdArg,
        choice: z
          .enum(['power', 'joker_color', 'bet_color', 'color_to_remove', 'movement_order'])
          .describe('Which choice BGA is asking for.'),
        value: rawArg('The answer, as BGA\'s client sends it (a power, a colour, or an order such as "inverse").'),
        confirmToken: confirmTokenParam,
      }),
    },
    async ({ table_id, choice, value, confirmToken }, ctx) => {
      const c = CHOICES[choice];
      return send(ctx, {
        tool: 'bga_downforce_choose',
        table_id,
        action: c.action,
        label: `${c.label}: ${value}`,
        gameArgs: { [c.key]: value },
        args: { table_id, choice, value },
        confirmToken,
        verified: c.verified,
      });
    },
  );
}
