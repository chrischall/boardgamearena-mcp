// Pickomino tools: a pure-maths advisor, three confirm-gated moves and an
// autoplay move that reads the position from the game's op log
// (../games/pickomino-state.ts). Its three actions were verified live by a
// whole hot-seat game on 2026-12-01. The action names and arguments come
// from the game's own BGA client bundle — `RollDice {lastop}`,
// `getadie {die, lastop}`, `getatile {from, pid, lastop}` — and are sent with
// the shared framework action shape in ./moves.ts. `lastop` is the id of the
// last operation the client processed: the highest `op_id` in gamedatas `op`
// (seen live 2026-12-01), which the tools read when it is not given.

import { McpToolError, confirmTokenParam, minifiedResult, toolAnnotations } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { BgaClient } from '../client.js';
import { PickominoInputError, advisePickomino, type StopChoice } from '../games/pickomino.js';
import { pickominoPosition } from '../games/pickomino-state.js';
import { isRanked, stateName } from '../tables.js';
import { RANKED_WARNING } from '../view.js';
import { bgaMeta } from './hints.js';
import { tableIdArg } from './common.js';
import { GATE, gatedMove, moveAnnotations, readGameTable, refuseIfNotMyTurn, stateNote } from './moves.js';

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
    `${what} ${LASTOP_NOTE} Live-verified by a whole hot-seat game (2026-12-01). The preview says whether the table ` +
    `is ranked. ${RANKED_WARNING} ${GATE}`;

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
        verified: true,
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
          'the chosen face. `die` is the face, 1-6 with 6 = worm. bga_pickomino_advise ranks the faces.',
      ),
      annotations: moveAnnotations('Pickomino: keep a face'),
      _meta: bgaMeta('change', { aliases: ['pickomino keep', 'keep worms', 'take dice'] }),
      inputSchema: z.object({
        table_id: tableIdArg,
        die: rawArg('The face to keep, 1-6 (6 = worm).'),
        lastop: lastopArg,
        confirmToken: confirmTokenParam,
      }),
    },
    async ({ table_id, die, lastop, confirmToken }, ctx) => {
      const { p, op } = await plan(table_id, lastop);
      const label = String(die) === '6' ? 'Keep the worms (die 6)' : `Keep die ${die}`;
      return gatedMove(client, ctx, {
        tool: 'bga_pickomino_take_die',
        verified: true,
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
          'grill (`from` = the tile, 21-36, `pid` = 0), or another player\'s top tile (`from` = that player\'s ' +
          'position counted on from yours, 1 = the next seat; `pid` = their player id). bga_pickomino_advise says ' +
          'which tile your sum reaches; bga_pickomino_play_recommended works this out itself.',
      ),
      annotations: moveAnnotations('Pickomino: take a tile'),
      _meta: bgaMeta('change', { aliases: ['pickomino take tile', 'steal tile', 'stop and take'] }),
      inputSchema: z.object({
        table_id: tableIdArg,
        from: rawArg('The grill tile (21-36), or for a steal the owner\'s position counted on from yours (1 = next seat).'),
        pid: rawArg('0 for a grill tile; for a steal, the owner\'s player id.'),
        lastop: lastopArg,
        confirmToken: confirmTokenParam,
      }),
    },
    async ({ table_id, from, pid, lastop, confirmToken }, ctx) => {
      const { p, op } = await plan(table_id, lastop);
      return gatedMove(client, ctx, {
        tool: 'bga_pickomino_take_tile',
        verified: true,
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

  server.registerTool(
    'bga_pickomino_play_recommended',
    {
      title: 'Pickomino: play the recommended move',
      description:
        'Play the advisor\'s move for whatever Pickomino decision is pending at a Board Game Arena table: roll, keep ' +
        'the best face of the roll, or stop and take a tile (from the grill, or the matching top tile of another ' +
        'player). The position (grill, stacks, kept dice, roll) is rebuilt from the game\'s operation log, and ' +
        '`lastop` is filled in. Plays your seat or, at a hot-seat table, the hot-seat seat whose turn it is. Loop ' +
        'bga_wait_for_turn and this to play a whole game. REFUSED on ranked tables (and when the ranked flag is ' +
        `unknown): autoplay is only for friendly / unranked tables. ${RANKED_WARNING} ${GATE}`,
      annotations: moveAnnotations('Pickomino: play the recommended move'),
      _meta: bgaMeta('change', { aliases: ['play my pickomino turn', 'pickomino autoplay', 'play pickomino for me'] }),
      inputSchema: z.object({ table_id: tableIdArg, confirmToken: confirmTokenParam }),
    },
    async ({ table_id, confirmToken }, ctx) => {
      const p = await readGameTable(client, table_id, GAME);
      const ranked = isRanked(p.rec);
      if (ranked !== false) {
        throw new McpToolError(
          `Table ${table_id} is ${ranked ? 'RANKED' : 'not known to be unranked'}: autoplay is refused there, because a ` +
            'program playing for you in ranked games breaks Board Game Arena\'s rules.',
          { hint: 'Use a friendly / unranked table, or decide the move yourself with bga_pickomino_advise.' },
        );
      }
      refuseIfNotMyTurn(p, 'bga_wait_for_turn waits until it is.');
      const pos = pickominoPosition(p.gd);
      const seat = pos.seats.find((s) => s.id === p.actor);
      if (!seat || pos.lastop === undefined) {
        throw new McpToolError(`Table ${table_id}'s operation log does not show your seat: there is no position to play from.`, {
          hint: 'Read the table with bga_get_game_state.',
        });
      }
      const others = pos.seats.filter((s) => s.id !== seat.id);
      const base = {
        kept: pos.kept,
        grill: pos.grill,
        opponent_tops: others.map((o) => pos.tops[o.id]).filter((t): t is number => t !== undefined),
        ...(pos.tops[seat.id] !== undefined ? { my_top: pos.tops[seat.id] } : {}),
      };
      const state = stateName(p.gd) ?? 'unknown';
      const lastop = pos.lastop;
      const move = (o: { action: string; gameArgs: Record<string, string | number>; label: string; why: string; verified: boolean }) =>
        gatedMove(client, ctx, {
          tool: 'bga_pickomino_play_recommended',
          gameLabel: GAME.label,
          action: o.action,
          summary: `${o.label} at Pickomino table ${p.ref.tableId} (the advisor's recommendation)`,
          plan: p,
          gameArgs: { ...o.gameArgs, lastop },
          preview: { move: o.label, why: o.why, kept: pos.kept, ...(pos.roll ? { roll: pos.roll } : {}), lastop, ...stateNote(p) },
          args: { table_id },
          confirmToken,
          next: 'bga_wait_for_turn, then this tool again.',
          verified: o.verified,
        });
      const take = (stop: StopChoice, why: string) => {
        if (stop.from === 'grill') {
          return move({ action: 'getatile', gameArgs: { from: stop.tile, pid: 0 }, label: `Stop and take tile ${stop.tile} from the grill`, why, verified: true });
        }
        const owner = others.find((o) => pos.tops[o.id] === stop.tile)!;
        // BGA's client sends a steal as the owner's position counted on from the player (1 = next seat).
        const n = pos.seats.length;
        const rel = owner.no < seat.no ? n - seat.no + owner.no : owner.no - seat.no;
        return move({ action: 'getatile', gameArgs: { from: rel, pid: owner.id }, label: `Stop and steal tile ${stop.tile} from another player`, why, verified: true });
      };

      if (state === 'playerTurn') {
        return move({ action: 'RollDice', gameArgs: {}, label: 'Roll the dice', why: 'A turn starts with a roll.', verified: true });
      }
      if (state === 'getdietile' && pos.roll) {
        const a = advisePickomino({ ...base, roll: pos.roll });
        if (a.bust || !a.best) {
          return move({ action: 'failedAttempt', gameArgs: {}, label: 'Give up the turn (bust)', why: a.recommendation, verified: false });
        }
        const face = a.best.face === 6 ? 'worm' : String(a.best.face);
        return move({ action: 'getadie', gameArgs: { die: a.best.face }, label: `Keep the ${a.best.count} × ${face}`, why: a.recommendation, verified: true });
      }
      if (state === 'diceortile' || state === 'onlytile') {
        const a = advisePickomino(base);
        if ((a.then === 'stop' || state === 'onlytile') && a.stop) return take(a.stop, a.recommendation);
        if (a.then === 'roll' && state === 'diceortile') {
          return move({ action: 'RollDice', gameArgs: {}, label: 'Roll the remaining dice', why: a.recommendation, verified: true });
        }
        return move({ action: 'failedAttempt', gameArgs: {}, label: 'Give up the turn (bust)', why: a.recommendation, verified: false });
      }
      throw new McpToolError(`Table ${table_id} is in state ${state}: there is no Pickomino decision to play.`, {
        hint: 'bga_wait_for_turn waits until there is.',
      });
    },
  );
}
