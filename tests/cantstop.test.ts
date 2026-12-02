import { describe, expect, it } from 'vitest';
import {
  COLUMN_LENGTHS,
  adviseCantStop,
  bustProbability,
  continueAdvice,
  legalOptions,
  normalizeBoard,
  optionsFromPossibleMoves,
  rankOptions,
  ruleOf28,
  type TurnState,
} from '../src/games/cantstop.js';
import { USER_ID } from './helpers.js';
import { OPPONENT_ID, cantstopGamedatas, cantstopHistory } from './fixtures.js';

/** A turn state for the active player built by hand: climbers (absolute steps), saved markers, won columns. */
function turn(over: Partial<TurnState> = {}): TurnState {
  return { climbers: {}, base: {}, blocked: [], wonByActive: 0, requiredColumns: 3, ...over };
}

describe('COLUMN_LENGTHS', () => {
  it('is the Can\'t Stop board: 3,5,7,9,11,13,11,9,7,5,3 for columns 2..12', () => {
    expect([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((c) => COLUMN_LENGTHS[c])).toEqual([3, 5, 7, 9, 11, 13, 11, 9, 7, 5, 3]);
  });
});

describe('normalizeBoard (live fixture: continueChoice, PlayerOne active)', () => {
  const board = normalizeBoard(cantstopGamedatas, USER_ID);

  it('reads the array-vs-object quirk: column 5 sent as ["8"] is the neutral climber at height 8', () => {
    const c5 = board.columns.find((c) => c.column === 5)!;
    expect(c5.neutral_steps).toBe(1); // 9 - 8
    expect(c5.mine_steps).toBe(0);
    expect(c5.opponents).toEqual([]);
  });

  it('height counts DOWN: steps = length - height, per column and per player', () => {
    const c8 = board.columns.find((c) => c.column === 8)!;
    expect(c8).toMatchObject({ length: 11, neutral_steps: 9, mine_steps: 7, remaining_for_me: 4 });
    expect(c8.opponents).toEqual([{ id: OPPONENT_ID, name: 'PlayerTwo', steps: 1 }]);
    const c4 = board.columns.find((c) => c.column === 4)!;
    expect(c4).toMatchObject({ length: 7, neutral_steps: 1, mine_steps: 0 });
    expect(c4.opponents).toEqual([{ id: OPPONENT_ID, name: 'PlayerTwo', steps: 3 }]);
    expect(board.columns.find((c) => c.column === 6)).toMatchObject({ mine_steps: 6, neutral_steps: 0 });
    expect(board.columns.find((c) => c.column === 7)).toMatchObject({ mine_steps: 5, length: 13 });
  });

  it('lists all eleven columns 2..12, none won yet', () => {
    expect(board.columns.map((c) => c.column)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(board.columns.every((c) => c.won_by === undefined)).toBe(true);
    expect(board.required_column_count).toBe(3);
  });

  it('builds the active player\'s turn state: climbers on 4, 5, 8 with saved bases', () => {
    expect(board.active_player).toBe(USER_ID);
    expect(board.turn.climbers).toEqual({ 4: 1, 5: 1, 8: 9 });
    expect(board.turn.base).toEqual({ 6: 6, 7: 5, 8: 7 });
    expect(board.turn.blocked).toEqual([]);
  });

  it('a player at height 0 has won the column; it is blocked for everyone', () => {
    const gd = { ...cantstopGamedatas, columns: { '12': { [OPPONENT_ID]: '0' }, '2': { [USER_ID]: '0' } } };
    const b = normalizeBoard(gd, USER_ID);
    expect(b.columns.find((c) => c.column === 12)!.won_by).toBe(OPPONENT_ID);
    expect(b.columns.find((c) => c.column === 2)!.won_by).toBe(USER_ID);
    expect(b.turn.blocked.sort((x, y) => x - y)).toEqual([2, 12]);
    expect(b.turn.wonByActive).toBe(1);
    expect(b.won).toEqual({ mine: [2], opponents: { [OPPONENT_ID]: [12] } });
  });

  it('survives columns sent as PHP [] (no markers at all)', () => {
    const b = normalizeBoard({ ...cantstopGamedatas, columns: [] }, USER_ID);
    expect(b.turn.climbers).toEqual({});
    expect(b.columns).toHaveLength(11);
  });
});

describe('bustProbability (exact, 1296 rolls)', () => {
  it('no climbers placed: a bust is impossible', () => {
    expect(bustProbability(turn())).toEqual({ bust_rolls: 0, rolls: 1296, probability: 0 });
  });

  it('matches the published odds: 6-7-8 succeeds 92%, 2-3-12 succeeds 44%', () => {
    const p678 = bustProbability(turn({ climbers: { 6: 1, 7: 1, 8: 1 } }));
    expect(p678.rolls).toBe(1296);
    expect(Math.round((1 - p678.probability) * 100)).toBe(92);
    const p2312 = bustProbability(turn({ climbers: { 2: 1, 3: 1, 12: 1 } }));
    expect(Math.round((1 - p2312.probability) * 100)).toBe(44);
  });

  it('a climber at the top of its column (topped this turn) cannot move: it is as good as blocked', () => {
    const topped = bustProbability(turn({ climbers: { 7: 13, 6: 1, 8: 1 } }));
    expect(topped.probability).toBeGreaterThan(bustProbability(turn({ climbers: { 6: 1, 7: 1, 8: 1 } })).probability);
    // independent count: rolls with no pair summing to 6 or 8
    let busts = 0;
    for (let i = 0; i < 1296; i++) {
      const d = [i % 6, Math.floor(i / 6) % 6, Math.floor(i / 36) % 6, Math.floor(i / 216)].map((x) => x + 1);
      const sums = [d[0]! + d[1]!, d[2]! + d[3]!, d[0]! + d[2]!, d[1]! + d[3]!, d[0]! + d[3]!, d[1]! + d[2]!];
      if (!sums.some((s) => s === 6 || s === 8)) busts++;
    }
    expect(topped.bust_rolls).toBe(busts);
  });

  it('the fixture position (climbers 4, 5, 8) busts on an exact count of rolls', () => {
    const board = normalizeBoard(cantstopGamedatas, USER_ID);
    const p = bustProbability(board.turn);
    expect(p.rolls).toBe(1296);
    expect(Number.isInteger(p.bust_rolls)).toBe(true);
    expect(p.probability).toBeCloseTo(p.bust_rolls / 1296, 12);
    expect(p.probability).toBeGreaterThan(0.1);
    expect(p.probability).toBeLessThan(0.3);
  });
});

describe('legalOptions agrees with BGA\'s own possibleMoves (history fixture)', () => {
  type RollArgs = { dice: number[]; possibleMoves: unknown[] };
  const rolls = cantstopHistory.data.data
    .flatMap((m) => (m as { data: Array<{ type: string; args: unknown }> }).data)
    .filter((e) => e.type === 'rollDice')
    .map((e) => e.args as RollArgs);

  it('first roll of the game (no climbers): every pairing moves both columns', () => {
    const fromBga = optionsFromPossibleMoves(rolls[0]!.possibleMoves);
    const mine = legalOptions(rolls[0]!.dice, turn());
    expect(mine).toEqual(fromBga);
    expect(fromBga.map((o) => o.columns)).toEqual([[4, 9], [6, 7], [7, 6]]);
  });

  it('second roll (climbers on 6 and 7, one free): 5/9 are either-or, 8+6 moves both', () => {
    const state = turn({ climbers: { 6: 1, 7: 1 } });
    const fromBga = optionsFromPossibleMoves(rolls[1]!.possibleMoves);
    expect(legalOptions(rolls[1]!.dice, state)).toEqual(fromBga);
    expect(fromBga).toEqual([
      { combo_id: 0, combo_side: 0, columns: [5], both: false },
      { combo_id: 0, combo_side: 1, columns: [9], both: false },
      { combo_id: 1, combo_side: 0, columns: [5], both: false },
      { combo_id: 1, combo_side: 1, columns: [9], both: false },
      { combo_id: 2, combo_side: 0, columns: [8, 6], both: true },
    ]);
  });

  it('no pairing touching an open column: no options (a bust)', () => {
    expect(legalOptions([1, 1, 1, 1], turn({ climbers: { 6: 1, 7: 1, 8: 1 } }))).toEqual([]);
  });

  it('a doubled column moves twice when the climber has room, once when it would top out', () => {
    const twice = legalOptions([3, 4, 3, 4], turn({ climbers: { 7: 1 }, base: {} }));
    expect(twice.find((o) => o.combo_id === 0)).toEqual({ combo_id: 0, combo_side: 0, columns: [7, 7], both: true });
    const once = legalOptions([3, 4, 3, 4], turn({ climbers: { 7: 12 } }));
    expect(once.filter((o) => o.combo_id === 0)).toEqual([
      { combo_id: 0, combo_side: 0, columns: [7], both: false },
      { combo_id: 0, combo_side: 1, columns: [7], both: false },
    ]);
  });
});

describe('rankOptions', () => {
  it('prefers a pairing that keeps a climber free (lower bust odds after) over spending the last one', () => {
    const state = turn({ climbers: { 6: 1, 7: 1 } });
    const ranked = rankOptions(
      [
        { combo_id: 0, combo_side: 0, columns: [5], both: false },
        { combo_id: 2, combo_side: 0, columns: [6], both: false },
      ],
      state,
      {},
    );
    expect(ranked[0]!.columns).toEqual([6]);
    expect(ranked[0]!.rank).toBe(1);
    expect(ranked[0]!.bust_after).toBeLessThan(ranked[1]!.bust_after);
  });

  it('puts a game-winning choice first and flags it', () => {
    const state = turn({ climbers: { 2: 2 }, wonByActive: 2 });
    const ranked = rankOptions(
      [
        { combo_id: 0, combo_side: 0, columns: [7, 7], both: true },
        { combo_id: 1, combo_side: 0, columns: [2], both: false },
      ],
      state,
      {},
    );
    expect(ranked[0]).toMatchObject({ columns: [2], wins_game_if_you_stop: true, tops_columns: [2] });
  });

  it('discounts a column an opponent is close to winning', () => {
    const state = turn();
    const ranked = rankOptions(
      [
        { combo_id: 0, combo_side: 0, columns: [6], both: false },
        { combo_id: 1, combo_side: 0, columns: [8], both: false },
      ],
      state,
      { 6: 10 },
    );
    expect(ranked[0]!.columns).toEqual([8]);
  });
});

describe('ruleOf28', () => {
  it('counts weight × (steps advanced + 1 for placing) per climber, with the odd/even/high-low adjustments', () => {
    // fixture: 4 advanced 1 (4×2), 5 advanced 1 (3×2), 8 advanced 2 from base 7 (2×3) = 20; mixed → no adjustment
    expect(ruleOf28(turn({ climbers: { 4: 1, 5: 1, 8: 9 }, base: { 8: 7 } })).score).toBe(20);
    // all odd (3,5,7): +2; all ≤7: +4
    expect(ruleOf28(turn({ climbers: { 3: 1, 5: 1, 7: 1 } })).score).toBe(5 * 2 + 3 * 2 + 1 * 2 + 2 + 4);
    // all even (6,8,10): −2; mixed high/low
    expect(ruleOf28(turn({ climbers: { 6: 1, 8: 1, 10: 1 } })).score).toBe(2 * 2 + 2 * 2 + 4 * 2 - 2);
  });

  it('says stop at 28 or more once all three climbers are out, continue otherwise', () => {
    expect(ruleOf28(turn({ climbers: { 2: 3, 3: 1, 12: 1 } }))).toMatchObject({ says: 'stop' });
    expect(ruleOf28(turn({ climbers: { 7: 1 } }))).toMatchObject({ says: 'continue' });
  });
});

describe('continueAdvice', () => {
  it('fixture: a little at stake, ~20% bust → continue, with both signals reported', () => {
    const board = normalizeBoard(cantstopGamedatas, USER_ID);
    const a = continueAdvice(board.turn);
    expect(a.recommendation).toBe('continue');
    expect(a.at_stake_steps).toEqual({ 4: 1, 5: 1, 8: 2 });
    expect(a.rule_of_28.score).toBe(20);
    expect(a.bust.rolls).toBe(1296);
    expect(typeof a.expected_value_of_one_more_roll).toBe('number');
  });

  it('stop when stopping now wins the game', () => {
    const a = continueAdvice(turn({ climbers: { 7: 13 }, wonByActive: 2 }));
    expect(a.recommendation).toBe('stop');
    expect(a.wins_game_if_you_stop).toBe(true);
  });

  it('stop when a lot is at stake on risky outer columns', () => {
    const a = continueAdvice(turn({ climbers: { 2: 2, 3: 4, 12: 2 } }));
    expect(a.recommendation).toBe('stop');
  });
});

describe('adviseCantStop', () => {
  it('continueChoice fixture: board + bust odds + a continue/stop recommendation, no dice choices', () => {
    const a = adviseCantStop(cantstopGamedatas, USER_ID);
    expect(a.state).toBe('continueChoice');
    expect(a.your_turn).toBe(true);
    expect(a.continue_or_stop?.recommendation).toBe('continue');
    expect(a.dice_choices).toBeUndefined();
    expect(a.next_tool).toContain('bga_cantstop_continue');
  });

  it('diceChoice: ranks BGA\'s own possibleMoves and points at bga_cantstop_choose_dice', () => {
    const roll = (cantstopHistory.data.data[0] as { data: Array<{ type: string; args: unknown }> }).data.find(
      (e) => e.type === 'rollDice',
    )!.args as { dice: number[]; possibleMoves: unknown[] };
    const gd = {
      ...cantstopGamedatas,
      columns: [],
      gamestate: { id: 5, active_player: USER_ID, args: { dice: roll.dice, possibleMoves: roll.possibleMoves } },
    };
    const a = adviseCantStop(gd, USER_ID);
    expect(a.state).toBe('diceChoice');
    expect(a.dice).toEqual([2, 2, 4, 5]);
    // 6+7 and 7+6 are the same move: shown once, the other pairing listed as an alternative
    expect(a.dice_choices).toHaveLength(2);
    expect(a.dice_choices![0]!.rank).toBe(1);
    const sixSeven = a.dice_choices!.find((c) => c.columns.includes(6))!;
    expect(sixSeven.same_move_as).toEqual([{ combo_id: 2, combo_side: 0 }]);
    expect(a.next_tool).toContain('bga_cantstop_choose_dice');
  });

  it('failConfirm: says it is a bust and points at bga_cantstop_confirm_bust', () => {
    const gd = { ...cantstopGamedatas, gamestate: { id: 8, active_player: USER_ID, args: { dice: [1, 1, 1, 1], possibleMoves: [] } } };
    const a = adviseCantStop(gd, USER_ID);
    expect(a.state).toBe('failConfirm');
    expect(a.bust).toBe(true);
    expect(a.next_tool).toContain('bga_cantstop_confirm_bust');
  });

  it('a what-if roll is ranked from the dice alone when given', () => {
    const a = adviseCantStop(cantstopGamedatas, USER_ID, { dice: [1, 3, 4, 4] });
    expect(a.dice).toEqual([1, 3, 4, 4]);
    expect(a.dice_choices!.length).toBeGreaterThan(0);
    for (const c of a.dice_choices!) expect(c.columns.every((col) => [4, 5, 8].includes(col))).toBe(true);
  });

  it('not your turn: analysis is for the active player, flagged', () => {
    const a = adviseCantStop({ ...cantstopGamedatas, gamestate: { id: 3, active_player: OPPONENT_ID } }, USER_ID);
    expect(a.your_turn).toBe(false);
    expect(a.note).toMatch(/not your turn/i);
  });
});
