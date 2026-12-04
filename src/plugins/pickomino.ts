// Pickomino: a pure-maths advisor, three confirm-gated moves and autoplay that
// reads the position from the game's op log (src/games/pickomino-state.ts). A
// whole hot-seat game (2026-12-01) verified RollDice, getadie and getatile. The
// action names and arguments come from the game's own BGA client bundle —
// `RollDice {lastop}`, `getadie {die, lastop}`, `getatile {from, pid, lastop}`.
// `lastop` is the highest `op_id` in gamedatas `op`, filled in when not given.

import {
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
  type PlayContext,
  type QueryValue,
  type Recommendation,
  type ToolKit,
} from '../plugin-sdk.js';
import { PickominoInputError, advisePickomino, type StopChoice } from '../games/pickomino.js';
import { latestOp, pickominoPosition } from '../games/pickomino-state.js';

function recommend(c: PlayContext): Recommendation {
  const pos = pickominoPosition(c.gd);
  const seat = pos.seats.find((s) => s.id === c.actor);
  if (!seat || pos.lastop === undefined) {
    throw new McpToolError(`Table ${c.tableId}'s operation log does not show your seat: there is no position to play from.`, {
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
  const lastop = pos.lastop;
  const shown = { kept: pos.kept, ...(pos.roll ? { roll: pos.roll } : {}), lastop };
  const move = (action: string, args: Record<string, QueryValue>, label: string, why: string): Recommendation => ({
    action,
    args: { ...args, lastop },
    label,
    why,
    preview: shown,
  });
  const take = (stop: StopChoice, why: string) => {
    if (stop.from === 'grill') return move('getatile', { from: stop.tile, pid: 0 }, `Stop and take tile ${stop.tile} from the grill`, why);
    const owner = others.find((o) => pos.tops[o.id] === stop.tile)!;
    // BGA's client sends a steal as the owner's position counted on from the player (1 = next seat).
    const n = pos.seats.length;
    const rel = owner.no < seat.no ? n - seat.no + owner.no : owner.no - seat.no;
    return move('getatile', { from: rel, pid: owner.id }, `Stop and steal tile ${stop.tile} from another player`, why);
  };
  const state = stateName(c.gd) ?? 'unknown';
  if (state === 'playerTurn') return move('RollDice', {}, 'Roll the dice', 'A turn starts with a roll.');
  if (state === 'getdietile' && pos.roll) {
    const a = advisePickomino({ ...base, roll: pos.roll });
    if (a.bust || !a.best) return move('failedAttempt', {}, 'Give up the turn (bust)', a.recommendation);
    const face = a.best.face === 6 ? 'worm' : String(a.best.face);
    return move('getadie', { die: a.best.face }, `Keep the ${a.best.count} × ${face}`, a.recommendation);
  }
  if (state === 'diceortile' || state === 'onlytile') {
    const a = advisePickomino(base);
    if ((a.then === 'stop' || state === 'onlytile') && a.stop) return take(a.stop, a.recommendation);
    if (a.then === 'roll' && state === 'diceortile') return move('RollDice', {}, 'Roll the remaining dice', a.recommendation);
    return move('failedAttempt', {}, 'Give up the turn (bust)', a.recommendation);
  }
  throw new McpToolError(`Table ${c.tableId} is in state ${state}: there is no Pickomino decision to play.`, {
    hint: 'bga_wait_for_turn waits until there is.',
  });
}

const face = z.coerce.number().int().min(1).max(6);
const tile = z.coerce.number().int().min(21).max(36);

/** A value passed to BGA exactly as given (its meaning comes from the game's client, not a live capture). */
const rawArg = (what: string) => z.union([z.number(), z.string().min(1).max(100)]).describe(what);

const lastopArg = rawArg(
  'Optional: the id of the last game operation (`lastop` in the game\'s own client). Omit it: the tool reads the ' +
    'highest op_id from the table\'s game state. BGA refuses a stale one.',
).optional();

const LASTOP_NOTE = 'Sends `lastop`, the id of the last game operation, read from the table unless given.';

const moveDescription = (what: string) =>
  `${what} ${LASTOP_NOTE} Live-verified by a whole hot-seat game (2026-12-01). The preview says whether the table ` +
  `is ranked. ${RANKED_WARNING} ${GATE}`;

/** Read the table, refuse someone else's turn, and work out `lastop`. */
async function plan(kit: ToolKit, tableId: number, given: number | string | undefined) {
  const p = await kit.read(tableId);
  refuseIfNotMyTurn(p, 'bga_list_tables shows which tables are waiting on you.');
  const op = given ?? latestOp(p.gd);
  if (op === undefined) {
    throw new McpToolError(`Table ${tableId}'s game state has no operation log to take \`lastop\` from.`, {
      hint: 'Pass lastop explicitly.',
    });
  }
  return { p, op };
}

export default definePlugin({
  apiVersion: 1,
  game: 'pickomino',
  label: 'Pickomino',
  actions: [
    { name: 'RollDice', args: { lastop: 'the highest op_id in gamedatas op (filled in)' }, verified: true, tool: 'bga_pickomino_roll' },
    {
      name: 'getadie',
      args: { die: 'the face to keep, 1-6 (6 = worm); every die of that face is kept', lastop: 'filled in' },
      verified: true,
      tool: 'bga_pickomino_take_die',
    },
    {
      name: 'getatile',
      args: {
        from: 'a grill tile (21-36), or for a steal the owner\'s position counted on from yours (1 = next seat)',
        pid: '0 for a grill tile; for a steal, the owner\'s player id',
        lastop: 'filled in',
      },
      verified: true,
      tool: 'bga_pickomino_take_tile',
    },
    { name: 'failedAttempt', args: { lastop: 'filled in' }, verified: false, tool: 'bga_pickomino_play_recommended' },
  ],
  notes: [
    'There is no board in gamedatas, only an operation log (op) the client replays; the position is rebuilt from it.',
    'A bust ends the turn on the server (state FAILED): failedAttempt was never needed in a live game.',
  ],
  position: (gd) => pickominoPosition(gd),
  recommend,
  fillArgs: (gd, _action, args) => {
    if (args.lastop !== undefined) return args;
    const op = latestOp(gd);
    return op === undefined ? args : { ...args, lastop: op };
  },
  tools: [
    defineTool({
      name: 'bga_pickomino_advise',
      title: 'Pickomino advice',
      kind: 'calc',
      description:
        'Advise on a Pickomino (Heckmeck) turn by exact maths — no table is read. Give the dice just rolled ' +
        '(`roll`, faces 1-6 where 6 = worm, worth 5), the dice already kept (`kept`, by face), the tiles on the ' +
        'grill (21-36), opponents\' top tiles and your own top tile. With a roll: every face you may keep ' +
        '(all dice of one face you have not kept yet), ranked by expected worms this turn, and whether to stop ' +
        'or roll on after. Without a roll: stop now (which tile) or roll again, with the chance the next roll ' +
        'busts. Models the published rules: a worm is needed to take a tile; a grill tile at or below your sum, ' +
        'or an opponent\'s top tile at exactly your sum (a steal counts their loss too — `steal_bonus`, ' +
        `default 1); a bust costs your top tile. ${RANKED_WARNING} Read-only; makes no request.`,
      aliases: ['pickomino', 'heckmeck', 'which dice to keep', 'should i stop'],
      input: {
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
      },
      handler: (input) => {
        try {
          return minifiedResult({ ...advisePickomino(input), warning: RANKED_RULE });
        } catch (e) {
          if (e instanceof PickominoInputError) throw new McpToolError(e.message, {});
          throw e;
        }
      },
    }),

    defineTool({
      name: 'bga_pickomino_roll',
      title: 'Pickomino: roll the dice',
      kind: 'move',
      description: moveDescription(
        'Roll the remaining dice in your Pickomino turn at a Board Game Arena table (action RollDice). ' +
          'bga_pickomino_advise says whether rolling beats stopping.',
      ),
      aliases: ['pickomino roll', 'roll again'],
      input: { table_id: tableIdArg, lastop: lastopArg },
      handler: async ({ table_id, lastop, confirmToken }, kit) => {
        const { p, op } = await plan(kit, table_id, lastop);
        return kit.send({
          action: 'RollDice',
          summary: `Roll the dice at Pickomino table ${p.ref.tableId}`,
          plan: p,
          gameArgs: { lastop: op },
          preview: { move: 'Roll the remaining dice', lastop: op, ...stateNote(p) },
          args: { table_id, lastop },
          confirmToken,
        });
      },
    }),

    defineTool({
      name: 'bga_pickomino_take_die',
      title: 'Pickomino: keep a face',
      kind: 'move',
      description: moveDescription(
        'Keep dice in your Pickomino turn at a Board Game Arena table (action getadie): BGA keeps every die of ' +
          'the chosen face. `die` is the face, 1-6 with 6 = worm. bga_pickomino_advise ranks the faces.',
      ),
      aliases: ['pickomino keep', 'keep worms', 'take dice'],
      input: { table_id: tableIdArg, die: rawArg('The face to keep, 1-6 (6 = worm).'), lastop: lastopArg },
      handler: async ({ table_id, die, lastop, confirmToken }, kit) => {
        const { p, op } = await plan(kit, table_id, lastop);
        const label = String(die) === '6' ? 'Keep the worms (die 6)' : `Keep die ${die}`;
        return kit.send({
          action: 'getadie',
          summary: `${label} at Pickomino table ${p.ref.tableId}`,
          plan: p,
          gameArgs: { die, lastop: op },
          preview: { move: label, die, lastop: op, ...stateNote(p) },
          args: { table_id, die, lastop },
          confirmToken,
        });
      },
    }),

    defineTool({
      name: 'bga_pickomino_take_tile',
      title: 'Pickomino: take a tile',
      kind: 'move',
      description: moveDescription(
        'Stop and take a tile in your Pickomino turn at a Board Game Arena table (action getatile): from the ' +
          'grill (`from` = the tile, 21-36, `pid` = 0), or another player\'s top tile (`from` = that player\'s ' +
          'position counted on from yours, 1 = the next seat; `pid` = their player id). bga_pickomino_advise says ' +
          'which tile your sum reaches; bga_pickomino_play_recommended works this out itself.',
      ),
      aliases: ['pickomino take tile', 'steal tile', 'stop and take'],
      input: {
        table_id: tableIdArg,
        from: rawArg('The grill tile (21-36), or for a steal the owner\'s position counted on from yours (1 = next seat).'),
        pid: rawArg('0 for a grill tile; for a steal, the owner\'s player id.'),
        lastop: lastopArg,
      },
      handler: async ({ table_id, from, pid, lastop, confirmToken }, kit) => {
        const { p, op } = await plan(kit, table_id, lastop);
        return kit.send({
          action: 'getatile',
          summary: `Take a tile (from ${from}, pid ${pid}) at Pickomino table ${p.ref.tableId}`,
          plan: p,
          gameArgs: { from, pid, lastop: op },
          preview: { move: 'Stop and take a tile', from, pid, lastop: op, ...stateNote(p) },
          args: { table_id, from, pid, lastop },
          confirmToken,
        });
      },
    }),

    defineTool({
      name: 'bga_pickomino_play_recommended',
      title: 'Pickomino: play the recommended move',
      kind: 'move',
      description:
        'Play the advisor\'s move for whatever Pickomino decision is pending at a Board Game Arena table: roll, keep ' +
        'the best face of the roll, or stop and take a tile (from the grill, or the matching top tile of another ' +
        'player). The position (grill, stacks, kept dice, roll) is rebuilt from the game\'s operation log, and ' +
        '`lastop` is filled in. Plays your seat or, at a hot-seat table, the hot-seat seat whose turn it is. Loop ' +
        'bga_wait_for_turn and this to play a whole game. REFUSED on ranked tables (and when the ranked flag is ' +
        `unknown): autoplay is only for friendly / unranked tables. ${RANKED_WARNING} ${GATE}`,
      aliases: ['play my pickomino turn', 'pickomino autoplay', 'play pickomino for me'],
      input: { table_id: tableIdArg },
      handler: ({ table_id, confirmToken }, kit) => kit.playRecommended(table_id, confirmToken),
    }),
  ],
});
