// Pickomino tools: a pure-maths advisor and three confirm-gated moves.
//
// No Pickomino gamedatas has been captured yet (docs/PLAN.md), so the advisor
// takes the position as explicit input and never reads the table, and the
// moves pass their arguments through raw. The action names and arguments come
// from the game's own BGA client bundle — `RollDice {lastop}`,
// `getadie {die, lastop}`, `getatile {from, pid, lastop}` — and are sent with
// the shared framework action shape in ./moves.ts. `lastop` is the id of the
// last operation the client processed: the highest `op_id` in gamedatas `op`
// (seen live 2026-12-01), which the tools read when it is not given.

import { McpToolError, confirmTokenParam, minifiedResult, toolAnnotations } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { BgaClient } from '../client.js';
import { PickominoInputError, advisePickomino } from '../games/pickomino.js';
import { RANKED_WARNING } from '../view.js';
import { bgaMeta } from './hints.js';
import { tableIdArg } from './common.js';
import { FRAMEWORK_DERIVED, GATE, gatedMove, moveAnnotations, readGameTable, refuseIfNotMyTurn, stateNote } from './moves.js';

const GAME = { name: 'pickomino', label: 'Pickomino' };

const face = z.coerce.number().int().min(1).max(6);
const tile = z.coerce.number().int().min(21).max(36);

/** A value passed to BGA exactly as given (its meaning comes from the game's client, not a live capture). */
const rawArg = (what: string) =>
  z.union([z.number(), z.string().min(1).max(100)]).describe(what);

const lastopArg = rawArg(
  'Optional: the id of the last game operation (`lastop` in the game\'s own client). Omit it: the tool reads the ' +
    'highest op_id from the table\'s game state. BGA refuses a stale one.',
).optional();

const LASTOP_NOTE =
  'Sends `lastop`, the id of the last game operation, read from the table unless given.';

/** The highest op_id in a Pickomino gamedatas `op` log: the `lastop` BGA's client would send. */
export function latestOp(gd: Record<string, unknown>): number | undefined {
  const op = gd.op;
  if (!op || typeof op !== 'object') return undefined;
  const ids = Object.values(op as Record<string, unknown>)
    .map((o) => Number((o as { op_id?: unknown })?.op_id))
    .filter((n) => Number.isInteger(n));
  return ids.length > 0 ? Math.max(...ids) : undefined;
}

export function registerPickominoTools(server: McpServer, client: BgaClient): void {
  server.registerTool(
    'bga_pickomino_advise',
    {
      title: 'Pickomino advice',
      description:
        'Advise on a Pickomino (Heckmeck) turn by exact maths — no table is read. Give the dice just rolled ' +
        '(`roll`, faces 1-6 where 6 = worm, worth 5), the dice already kept (`kept`, by face), the tiles on the ' +
        'grill (21-36), opponents\' top tiles and your own top tile. With a roll: every face you may keep ' +
        '(all dice of one face you have not kept yet), ranked by expected worms this turn, and whether to stop ' +
        'or roll on after. Without a roll: stop now (which tile) or roll again, with the chance the next roll ' +
        'busts. Models the published rules: a worm is needed to take a tile; a grill tile at or below your sum, ' +
        'or an opponent\'s top tile at exactly your sum (a steal counts their loss too — `steal_bonus`, ' +
        `default 1); a bust costs your top tile. ${RANKED_WARNING} Read-only; makes no request.`,
      annotations: toolAnnotations({ title: 'Pickomino advice', readOnly: true, idempotent: true, openWorld: false }),
      _meta: bgaMeta('lookup', { aliases: ['pickomino', 'heckmeck', 'which dice to keep', 'should i stop'] }),
      inputSchema: z.object({
        roll: z
          .array(face)
          .min(1)
          .max(8)
          .optional()
          .describe('The dice just rolled, faces 1-6 (6 = worm). Rolled + kept must make 8. Omit to ask stop-or-roll.'),
        kept: z
          .array(face)
          .max(8)
          .default([])
          .describe('Every die kept so far this turn, by face (e.g. three worms = [6, 6, 6]).'),
        grill: z.array(tile).max(16).describe('The tiles still face-up on the grill (21-36).'),
        opponent_tops: z.array(tile).max(7).default([]).describe('The top tile of each opponent\'s stack.'),
        my_top: tile.optional().describe('Your own top tile — lost on a bust.'),
        steal_bonus: z.coerce
          .number()
          .min(0)
          .max(5)
          .optional()
          .describe('Extra weight on a steal: value = worms × (1 + steal_bonus). Default 1.'),
      }),
    },
    async (input) => {
      try {
        return minifiedResult({ ...advisePickomino(input), warning: RANKED_WARNING });
      } catch (e) {
        if (e instanceof PickominoInputError) throw new McpToolError(e.message, {});
        throw e;
      }
    },
  );

  const moveDescription = (what: string) =>
    `${what} ${LASTOP_NOTE} ${FRAMEWORK_DERIVED} The preview says whether the table is ranked. ` +
    `${RANKED_WARNING} ${GATE}`;

  /** Read the table, refuse another game or someone else's turn. */
  const plan = async (tableId: number, given: number | string | undefined) => {
    const p = await readGameTable(client, tableId, GAME);
    refuseIfNotMyTurn(p, 'bga_list_tables shows which tables are waiting on you.');
    const op = given ?? latestOp(p.gd);
    if (op === undefined) {
      throw new McpToolError(`Table ${tableId}'s game state has no operation log to take \`lastop\` from.`, {
        hint: 'Pass lastop explicitly.',
      });
    }
    return { p, op };
  };
  const next = 'Read the new position with bga_get_game_state.';

  server.registerTool(
    'bga_pickomino_roll',
    {
      title: 'Pickomino: roll the dice',
      description: moveDescription(
        'Roll the remaining dice in your Pickomino turn at a Board Game Arena table (action RollDice). ' +
          'bga_pickomino_advise says whether rolling beats stopping.',
      ),
      annotations: moveAnnotations('Pickomino: roll the dice'),
      _meta: bgaMeta('change', { aliases: ['pickomino roll', 'roll again'] }),
      inputSchema: z.object({ table_id: tableIdArg, lastop: lastopArg, confirmToken: confirmTokenParam }),
    },
    async ({ table_id, lastop, confirmToken }, ctx) => {
      const { p, op } = await plan(table_id, lastop);
      return gatedMove(client, ctx, {
        tool: 'bga_pickomino_roll',
        gameLabel: GAME.label,
        action: 'RollDice',
        summary: `Roll the dice at Pickomino table ${p.ref.tableId}`,
        plan: p,
        gameArgs: { lastop: op },
        preview: { move: 'Roll the remaining dice', lastop: op, ...stateNote(p) },
        args: { table_id, lastop },
        confirmToken,
        next,
      });
    },
  );

  server.registerTool(
    'bga_pickomino_take_die',
    {
      title: 'Pickomino: keep a face',
      description: moveDescription(
        'Keep dice in your Pickomino turn at a Board Game Arena table (action getadie): BGA keeps every die of ' +
          'the chosen face. `die` is passed as BGA\'s client sends it (expected to be the face, 1-6 with 6 = ' +
          'worm). bga_pickomino_advise ranks the faces.',
      ),
      annotations: moveAnnotations('Pickomino: keep a face'),
      _meta: bgaMeta('change', { aliases: ['pickomino keep', 'keep worms', 'take dice'] }),
      inputSchema: z.object({
        table_id: tableIdArg,
        die: rawArg('The die to keep, as BGA\'s client sends it (expected: the face, 1-6, 6 = worm).'),
        lastop: lastopArg,
        confirmToken: confirmTokenParam,
      }),
    },
    async ({ table_id, die, lastop, confirmToken }, ctx) => {
      const { p, op } = await plan(table_id, lastop);
      const label = String(die) === '6' ? 'Keep the worms (die 6)' : `Keep die ${die}`;
      return gatedMove(client, ctx, {
        tool: 'bga_pickomino_take_die',
        gameLabel: GAME.label,
        action: 'getadie',
        summary: `${label} at Pickomino table ${p.ref.tableId}`,
        plan: p,
        gameArgs: { die, lastop: op },
        preview: { move: label, die, lastop: op, ...stateNote(p) },
        args: { table_id, die, lastop },
        confirmToken,
        next,
      });
    },
  );

  server.registerTool(
    'bga_pickomino_take_tile',
    {
      title: 'Pickomino: take a tile',
      description: moveDescription(
        'Stop and take a tile in your Pickomino turn at a Board Game Arena table (action getatile): from the ' +
          'grill, or an opponent\'s top tile. `from` and `pid` are passed exactly as BGA\'s client sends them ' +
          '(`pid` = the player whose tile it is). bga_pickomino_advise says which tile your sum reaches.',
      ),
      annotations: moveAnnotations('Pickomino: take a tile'),
      _meta: bgaMeta('change', { aliases: ['pickomino take tile', 'steal tile', 'stop and take'] }),
      inputSchema: z.object({
        table_id: tableIdArg,
        from: rawArg('Where the tile is taken from, as BGA\'s client sends it.'),
        pid: rawArg('The player id BGA\'s client sends with the tile (the tile\'s owner for a steal).'),
        lastop: lastopArg,
        confirmToken: confirmTokenParam,
      }),
    },
    async ({ table_id, from, pid, lastop, confirmToken }, ctx) => {
      const { p, op } = await plan(table_id, lastop);
      return gatedMove(client, ctx, {
        tool: 'bga_pickomino_take_tile',
        gameLabel: GAME.label,
        action: 'getatile',
        summary: `Take a tile (from ${from}, pid ${pid}) at Pickomino table ${p.ref.tableId}`,
        plan: p,
        gameArgs: { from, pid, lastop: op },
        preview: { move: 'Stop and take a tile', from, pid, lastop: op, ...stateNote(p) },
        args: { table_id, from, pid, lastop },
        confirmToken,
        next,
      });
    },
  );
}
