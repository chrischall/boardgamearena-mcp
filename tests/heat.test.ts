import { describe, expect, it } from 'vitest';
import { adviseHeatPlan, chooseSlipstream, chooseSpeed, chooseReact, cornersCrossed, heatPosition } from '../src/games/heat.js';

// A synthetic circuit: cells are numbered along the track (one lane). Corner 10 (limit 2) is crossed
// on entering cell 10; corner 30 (limit 6) on entering cell 30. Each corner's sector is its cells.
const range = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => a + i);
const circuit = {
  corners: {
    '10': { speed: 2, sector: range(10, 30) },
    '30': { speed: 6, sector: [...range(30, 60), ...range(0, 10)] },
  },
};
const gdAt = (o: { cell: number; gear: number; heat: number; hand: Record<string, number | number[]> }) => ({
  circuitDatas: circuit,
  constructors: {
    '0': { id: 0, pId: 7, carCell: o.cell, gear: o.gear, engine: Object.fromEntries(range(0, o.heat).map((i) => [String(900 + i), { id: 900 + i }])), distanceToCorner: 0 },
  },
  gamestate: {
    args: {
      _private: {
        gear: String(o.gear),
        cards: Object.keys(o.hand).map(Number),
        speeds: o.hand,
        cells: range(o.cell, o.cell + 29).map((c) => c % 60),
      },
    },
  },
});

describe('heat corners', () => {
  it('finds the corner lines a move crosses and their limits', () => {
    const pos = heatPosition(gdAt({ cell: 8, gear: 1, heat: 0, hand: { 1: 1 } }), '7');
    expect(cornersCrossed(pos, 1)).toEqual([]);
    expect(cornersCrossed(pos, 2)).toEqual([{ corner: 10, limit: 2, steps: 2 }]);
    expect(cornersCrossed(pos, 23).map((c) => c.corner)).toEqual([10, 30]);
  });
});

describe('adviseHeatPlan', () => {
  it('right before a limit-2 corner with an empty engine, plays no more than 2 speed (no spin-out)', () => {
    const gd = gdAt({ cell: 9, gear: 2, heat: 0, hand: { 1: 1, 2: 1, 3: 4, 4: 4, 5: 3, 6: 3, 7: 2 } });
    const a = adviseHeatPlan(heatPosition(gd, '7'));
    expect(a.best.max_speed).toBeLessThanOrEqual(2);
    expect(a.best.spin_chance).toBe(0);
  });

  it('pays Heat to take a corner fast only when it can afford it, and never risks a spin-out it can avoid', () => {
    const gd = gdAt({ cell: 9, gear: 2, heat: 1, hand: { 1: 1, 2: 1, 3: 4, 4: 4, 5: 3, 6: 3, 7: 2 } });
    const a = adviseHeatPlan(heatPosition(gd, '7'));
    expect(a.best.spin_chance).toBe(0);
    expect(a.best.heat_cost).toBeLessThanOrEqual(1);
  });

  it('on a long straight shifts up and plays its high cards', () => {
    const gd = gdAt({ cell: 31, gear: 2, heat: 6, hand: { 1: 1, 2: 1, 3: 4, 4: 4, 5: 3, 6: 3, 7: 2 } });
    const a = adviseHeatPlan(heatPosition(gd, '7'));
    expect(a.best.card_ids.length).toBeGreaterThanOrEqual(3);
    expect(a.best.min_speed).toBeGreaterThanOrEqual(10);
    expect(a.best.spin_chance).toBe(0);
  });

  it('with only Stress cards before a tight corner, plays as few as the gears allow', () => {
    const s = [1, 2, 3, 4];
    const gd = gdAt({ cell: 9, gear: 2, heat: 0, hand: { 1: s, 2: s, 3: s, 4: s, 5: s, 6: s, 7: s } });
    const a = adviseHeatPlan(heatPosition(gd, '7'));
    expect(a.best.card_ids).toHaveLength(1);
    expect(a.best.spin_chance).toBeCloseTo(0.5);
  });

  it('does not stop just short of a tight corner in a gear it cannot get down from in time (a spin-out next turn)', () => {
    const far = {
      corners: { '18': { speed: 2, sector: range(18, 40) }, '40': { speed: 9, sector: [...range(40, 60), ...range(0, 18)] } },
    };
    const gd = { ...gdAt({ cell: 0, gear: 4, heat: 0, hand: { 1: 4, 2: 4, 3: 4, 4: 4, 5: 1, 6: 1 } }), circuitDatas: far };
    const a = adviseHeatPlan(heatPosition(gd, '7'));
    // 16 lands 1 space short of the limit-2 corner in gear 4 with no Heat: next turn's 3+ cards spin out.
    expect(a.best.max_speed).toBeLessThan(16);
  });

  it('cannot shift two gears without Heat to pay for it', () => {
    const gd = gdAt({ cell: 31, gear: 1, heat: 0, hand: { 1: 4, 2: 4, 3: 4, 4: 4, 5: 3, 6: 3, 7: 2 } });
    const a = adviseHeatPlan(heatPosition(gd, '7'));
    expect(a.best.card_ids.length).toBeLessThanOrEqual(2);
  });
});

describe('the other Heat decisions', () => {
  it('chooseSpeed: least Heat first, then the furthest move', () => {
    const c = chooseSpeed({ speeds: { '7': { heatCosts: 2, choices: [{ a: 3 }] }, '5': { heatCosts: 0, choices: [{ b: 1 }] }, '4': { choices: [{ c: 1 }] } } });
    expect(c).toEqual({ speed: 5, choice: { b: 1 } });
  });

  it('slipstream: only when it adds no Heat', () => {
    expect(chooseSlipstream({ speeds: { '2': 40 }, currentHeatCost: 0, heatCosts: { '2': 1 } })).toBe(0);
    expect(chooseSlipstream({ speeds: { '1': 40, '2': 41 }, currentHeatCost: 1, heatCosts: { '1': 1, '2': 1 } })).toBe(2);
    expect(chooseSlipstream({ speeds: {} })).toBe(0);
  });

  it('react: mandatory and cooldown first; skips a speed symbol that would cost Heat', () => {
    const base = { currentHeatCost: 0, canPass: true };
    expect(chooseReact({ ...base, symbols: { cooldown: { doable: true, used: false, max: 3, entries: { gear: {} } } } }, 2)).toMatchObject({ symbol: 'cooldown', n: 3 });
    expect(chooseReact({ ...base, symbols: { adrenaline: { doable: true, used: false, max: 1, entries: { adrenaline: {} }, heatCosts: { 1: { 10: 1 } } } } }, 2)).toEqual({ pass: true });
    expect(chooseReact({ ...base, symbols: { adrenaline: { doable: true, used: false, max: 1, entries: { adrenaline: {} }, heatCosts: { 1: {} } } } }, 2)).toMatchObject({ symbol: 'adrenaline' });
    expect(chooseReact({ ...base, symbols: { boost: { doable: true, used: false, max: 1, entries: { x: {} } } } }, 0)).toEqual({ pass: true });
    expect(chooseReact({ currentHeatCost: 0, canPass: false, symbols: {} }, 0)).toEqual({ cry: true });
  });
});

describe('react: Boost', () => {
  it('checks the worst flip (heatCosts keyed by the flipped value 1-4) but sends the entry count it offers', () => {
    const args = {
      currentHeatCost: 0,
      canPass: true,
      symbols: { 'heated-boost': { doable: true, used: false, max: 1, entries: { 'heated-boost': {} }, heatCosts: { 1: [], 2: [], 3: [], 4: [] } } },
    };
    expect(chooseReact(args, 5)).toEqual({ symbol: 'heated-boost', entries: ['heated-boost'], n: 1 });
    const risky = { ...args, symbols: { 'heated-boost': { ...args.symbols['heated-boost'], heatCosts: { 1: [], 2: [], 3: [], 4: { 12: 1 } } } } };
    expect(chooseReact(risky, 5)).toEqual({ pass: true });
  });
});
