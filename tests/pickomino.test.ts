import { describe, expect, it } from 'vitest';
import { advisePickomino, faceValue, tileWorms } from '../src/games/pickomino.js';

// Pure maths: no table, no network.

const ALL_TILES = Array.from({ length: 16 }, (_, i) => 21 + i);

describe('scoring basics', () => {
  it('the worm (6) scores 5; other faces score their pips', () => {
    expect([1, 2, 3, 4, 5, 6].map(faceValue)).toEqual([1, 2, 3, 4, 5, 5]);
  });

  it('tiles 21-24 carry 1 worm, 25-28 two, 29-32 three, 33-36 four', () => {
    expect([21, 24, 25, 28, 29, 32, 33, 36].map(tileWorms)).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
    expect(() => tileWorms(20)).toThrow();
    expect(() => tileWorms(37)).toThrow();
  });
});

describe('advisePickomino with a roll', () => {
  it('a roll showing only faces already kept is a bust: no options, and the top tile is lost', () => {
    const a = advisePickomino({ roll: [6, 5, 5], kept: [6, 6, 5, 4, 4], grill: ALL_TILES, my_top: 30 });
    expect(a.bust).toBe(true);
    expect(a.options).toEqual([]);
    expect(a.expected_value).toBe(-3);
    expect(a.recommendation).toMatch(/bust/i);
  });

  it('cannot re-keep a face: only new faces are offered, and all dice of a face are kept together', () => {
    const a = advisePickomino({ roll: [6, 6, 3, 3, 1], kept: [6, 4, 4], grill: ALL_TILES });
    expect(a.options.map((o) => o.face).sort()).toEqual([1, 3]);
    const three = a.options.find((o) => o.face === 3)!;
    expect(three.count).toBe(2);
    expect(three.new_sum).toBe(5 + 8 + 6);
    expect(three.dice_left).toBe(3);
  });

  it('the last die: keeping it reaches 37 and takes the highest grill tile at or below the sum', () => {
    // Kept 3 worms (15) + three 5s (15) + one 4 = 34; rolling the 8th die shows a 3 → 37.
    const a = advisePickomino({ roll: [3], kept: [6, 6, 6, 5, 5, 5, 4], grill: ALL_TILES });
    expect(a.bust).toBe(false);
    expect(a.options).toHaveLength(1);
    const o = a.options[0]!;
    expect(o.new_sum).toBe(37);
    expect(o.dice_left).toBe(0);
    expect(o.then).toBe('stop');
    expect(o.stop).toEqual({ tile: 36, from: 'grill', worms: 4, value: 4 });
    expect(o.expected_value).toBe(4);
    expect(a.best?.face).toBe(3);
  });

  it('must have a worm to take a tile: without one, a big sum with no dice left is a bust', () => {
    // 5,5,5 + 4,4 + 3,3 = 29 with no worm; the last die shows a 1 → 30, still no worm.
    const a = advisePickomino({ roll: [1], kept: [5, 5, 5, 4, 4, 3, 3], grill: ALL_TILES, my_top: 25 });
    const o = a.options[0]!;
    expect(o.stop).toBeUndefined();
    expect(o.then).toBe('bust');
    expect(o.expected_value).toBe(-2);
  });

  it('steals an opponent\'s top tile on an exact sum, counting their loss (steal_bonus, default 1)', () => {
    const a = advisePickomino({ roll: [3], kept: [6, 6, 6, 5, 5, 5, 1], grill: [21], opponent_tops: [33] });
    // Three worms 15 + three 5s 15 + one 1 = 31; a 3 makes 34 (no opponent shows 34 → grill).
    const o = a.options[0]!;
    expect(o.new_sum).toBe(34);
    expect(o.stop?.from).toBe('grill');
    const b = advisePickomino({ roll: [2], kept: [6, 6, 6, 5, 5, 5, 1], grill: [21], opponent_tops: [33] });
    const s = b.options[0]!;
    expect(s.new_sum).toBe(33);
    expect(s.stop).toEqual({ tile: 33, from: 'opponent', worms: 4, value: 8 });
    const c = advisePickomino({ roll: [2], kept: [6, 6, 6, 5, 5, 5, 1], grill: [21], opponent_tops: [33], steal_bonus: 0 });
    expect(c.options[0]!.stop?.value).toBe(4);
  });

  it('checks the roll size: dice rolled + dice kept must be 8', () => {
    expect(() => advisePickomino({ roll: [1, 2], kept: [6], grill: ALL_TILES })).toThrow(/8/);
  });

  it('refuses a face outside 1-6 and a tile outside 21-36', () => {
    expect(() => advisePickomino({ roll: [7], kept: [6, 6, 6, 5, 5, 5, 4], grill: ALL_TILES })).toThrow();
    expect(() => advisePickomino({ kept: [], grill: [20] })).toThrow();
  });

  it('a full opening roll ranks every face by expected value and recommends rolling on', () => {
    const a = advisePickomino({ roll: [6, 6, 5, 4, 3, 2, 1, 1], kept: [], grill: ALL_TILES });
    expect(a.options.map((o) => o.face).sort()).toEqual([1, 2, 3, 4, 5, 6]);
    const evs = a.options.map((o) => o.expected_value);
    expect([...evs].sort((x, y) => y - x)).toEqual(evs);
    expect(a.best?.then).toBe('roll');
    for (const o of a.options) expect(o.expected_value).toBeGreaterThan(0);
  });
});

describe('advisePickomino without a roll (stop or roll again?)', () => {
  // Kept 3 worms, three 5s, one 4 = 34, worm in hand, one die left.
  const kept = [6, 6, 6, 5, 5, 5, 4];

  it('one die left: half the faces (1-3) are new, so the next roll busts 50% of the time', () => {
    const a = advisePickomino({ kept, grill: [21] });
    expect(a.bust_chance_next_roll).toBeCloseTo(0.5, 10);
    expect(a.stop).toEqual({ tile: 21, from: 'grill', worms: 1, value: 1 });
    // Rolling: 1/2 × (still only tile 21 = 1 worm) + 1/2 × bust (0) = 0.5 < 1 → stop.
    expect(a.roll_ev).toBeCloseTo(0.5, 10);
    expect(a.then).toBe('stop');
  });

  it('a bust costs the top tile: with tile 36 on top the roll is worse still', () => {
    const a = advisePickomino({ kept, grill: [21], my_top: 36 });
    expect(a.roll_ev).toBeCloseTo(0.5 * 1 + 0.5 * -4, 10);
    expect(a.then).toBe('stop');
  });

  it('rolls when stopping is impossible (no worm yet)', () => {
    const a = advisePickomino({ kept: [5, 5, 5], grill: ALL_TILES });
    expect(a.stop).toBeUndefined();
    expect(a.then).toBe('roll');
  });

  it('start of turn (nothing kept): roll, with a positive expected value on a full grill', () => {
    const a = advisePickomino({ kept: [], grill: ALL_TILES });
    expect(a.then).toBe('roll');
    expect(a.roll_ev).toBeGreaterThan(0);
    expect(a.bust_chance_next_roll).toBe(0);
  });
});
