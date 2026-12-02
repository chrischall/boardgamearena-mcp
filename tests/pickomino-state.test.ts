import { describe, expect, it } from 'vitest';
import ops from '../docs/recon/pickomino-ops.json' with { type: 'json' };
import { pickominoPosition } from '../src/games/pickomino-state.js';

// docs/recon/pickomino-ops.json: a live two-seat hot-seat game's op log (2026-12-01),
// ids and names anonymised. Seat 1 = 1000009, seat 2 = 1000001.

type Op = { op_id: string; op_op: string; op_args: string; op_player: string };
const upTo = (last: number) =>
  Object.fromEntries(Object.entries(ops as Record<string, Op>).filter(([id]) => Number(id) <= last));
const at = (last: number) => pickominoPosition({ op: upTo(last) });

describe('pickominoPosition (from the op log)', () => {
  it('reads the seats and starts with all sixteen tiles on the grill', () => {
    const p = at(6);
    expect(p.seats).toEqual([
      { id: '1000009', no: 1 },
      { id: '1000001', no: 2 },
    ]);
    expect(p.grill).toEqual(Array.from({ length: 16 }, (_, i) => 21 + i));
    expect(p.active_seat).toBe(1);
    expect(p.lastop).toBe(6);
  });

  it('a fresh roll is pending until a face is kept', () => {
    expect(at(6)).toMatchObject({ roll: [6, 4, 6, 2, 2, 3, 4, 1], kept: [] });
    expect(at(7)).toMatchObject({ roll: undefined, kept: [6, 6] });
  });

  it('keeps accumulate across the turn and reset at the next START', () => {
    expect(at(13).kept).toEqual([6, 6, 5, 4, 4, 3, 3]);
    expect(at(18)).toMatchObject({ kept: [], active_seat: 2, roll: undefined });
  });

  it('a tile taken from the grill leaves it and becomes that seat\'s top', () => {
    const p = at(18);
    expect(p.grill).not.toContain(29);
    expect(p.tops).toEqual({ '1000009': 29 });
    expect(p.stacks).toEqual({ '1000009': [29], '1000001': [] });
  });

  it('a bust returns the top tile to the grill and turns over the highest one', () => {
    const before = at(75);
    expect(before.stacks['1000001']).toEqual([28]);
    const p = at(82);
    expect(p.stacks['1000001']).toEqual([]);
    expect(p.tops['1000001']).toBeUndefined();
    expect(p.grill).toContain(28);
    expect(p.grill).not.toContain(36);
    expect(p.active_seat).toBe(1);
  });

  it('the position at the end of the capture', () => {
    const p = at(88);
    expect(p).toMatchObject({
      active_seat: 1,
      kept: [6, 6, 5, 5, 4, 4],
      roll: undefined,
      grill: [21, 22, 24, 25, 26, 28, 30, 31, 32, 33, 34, 35],
      stacks: { '1000009': [29, 27, 23], '1000001': [] },
      lastop: 88,
    });
  });

  it('a steal moves the owner\'s top tile onto the taker (SHOW 0,<taker>,<tile>,<owner seat>, seen live)', () => {
    // After op 52 seat 2 holds [28]; seat 1 steals it.
    const op = {
      ...upTo(52),
      '53': { op_id: '53', op_op: 'START', op_args: '0,1', op_player: '0' },
      '54': { op_id: '54', op_op: 'SHOW', op_args: '0,1,28,2', op_player: '0' },
      '55': { op_id: '55', op_op: 'SHOW', op_args: '0,2,0', op_player: '0' },
    };
    const p = pickominoPosition({ op });
    expect(p.stacks).toEqual({ '1000009': [29, 27, 28], '1000001': [] });
    expect(p.grill).not.toContain(28);
  });

  it('an empty or missing op log is an empty position, not a throw', () => {
    expect(pickominoPosition({}).seats).toEqual([]);
  });
});
