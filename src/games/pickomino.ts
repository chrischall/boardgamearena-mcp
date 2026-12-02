// Pickomino (Heckmeck) advisor — pure maths, no BGA state.
//
// BGA's Pickomino gamedatas hold no board, only an op log (live capture:
// docs/recon/pickomino-ops.json); src/games/pickomino-state.ts rebuilds the
// position from it. This file only does the maths.
//
// Rules modelled (the published board game):
// - 8 dice, faces 1-5 and the worm (face 6), which scores 5.
// - Each roll you must keep ALL dice of ONE face you have not kept before; a
//   roll with no new face is a bust. Kept dice are set aside; the rest may be
//   re-rolled.
// - After keeping you may stop, but only with at least one worm kept: take the
//   grill tile equal to your sum or, if gone, the highest grill tile below it;
//   or steal an opponent's top tile showing EXACTLY your sum.
// - A bust (no new face, or no dice left and no tile to take) returns your top
//   tile to the grill — scored here as losing its worms. (The rule that also
//   turns the grill's highest tile face down is not modelled.)
// - Tiles 21-24 carry 1 worm, 25-28 two, 29-32 three, 33-36 four.
//
// Value = expected worms gained this turn: a grill tile counts its worms, a
// steal counts its worms × (1 + steal_bonus) (default 1: the opponent's loss
// counts as much as your gain), a bust counts minus the worms of your top
// tile. The value is exact: a memoised dynamic programme over (faces kept,
// dice left, sum) with every roll enumerated as a multinomial count vector.

export const WORM = 6;
export const DICE = 8;
export const FACES = [1, 2, 3, 4, 5, 6] as const;

/** The score of one die face: the worm (6) counts 5. */
export function faceValue(face: number): number {
  assertFace(face);
  return face === WORM ? 5 : face;
}

/** The worms on a tile 21-36. */
export function tileWorms(tile: number): number {
  assertTile(tile);
  return Math.floor((tile - 21) / 4) + 1;
}

export class PickominoInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PickominoInputError';
  }
}

function assertFace(f: number): void {
  if (!Number.isInteger(f) || f < 1 || f > 6) throw new PickominoInputError(`A die face must be 1-6 (6 = worm), got ${f}.`);
}

function assertTile(t: number): void {
  if (!Number.isInteger(t) || t < 21 || t > 36) throw new PickominoInputError(`A tile must be 21-36, got ${t}.`);
}

export interface PickominoInput {
  /** The dice just rolled (faces 1-6). Omit to ask "stop or roll again?" for what is kept. */
  roll?: readonly number[];
  /** Every die kept so far this turn, by face (e.g. three worms kept = [6, 6, 6]). */
  kept: readonly number[];
  /** Tiles still face-up on the grill. */
  grill: readonly number[];
  /** The top tile of each opponent's stack. */
  opponent_tops?: readonly number[];
  /** Your own top tile (lost on a bust). */
  my_top?: number;
  /** Extra weight on a steal: value = worms × (1 + steal_bonus). Default 1. */
  steal_bonus?: number;
}

export interface StopChoice {
  tile: number;
  from: 'grill' | 'opponent';
  worms: number;
  value: number;
}

export interface KeepOption {
  face: number;
  count: number;
  new_sum: number;
  dice_left: number;
  has_worm: boolean;
  /** The best tile you could take right after keeping, if any. */
  stop?: StopChoice;
  /** Expected value of rolling on after keeping (when dice remain). */
  roll_ev?: number;
  /** Chance the next roll busts, if you roll on. */
  bust_chance_next_roll?: number;
  then: 'stop' | 'roll' | 'bust';
  expected_value: number;
}

export interface PickominoAdvice {
  sum_kept: number;
  dice_left: number;
  has_worm: boolean;
  bust_value: number;
  /** With a roll: every legal keep, best first. */
  options: KeepOption[];
  best?: KeepOption;
  bust: boolean;
  /** Without a roll: the tile you could take now, the roll-on value, and the call. */
  stop?: StopChoice;
  roll_ev?: number;
  bust_chance_next_roll?: number;
  then?: 'stop' | 'roll' | 'bust';
  expected_value: number;
  recommendation: string;
}

const bit = (face: number) => 1 << (face - 1);
const WORM_BIT = bit(WORM);
const EPS = 1e-9;

interface Outcome {
  counts: number[]; // index 0..5 → faces 1..6
  p: number;
}

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

/** Every count vector of `n` dice over 6 faces, with its probability. */
function outcomesFor(n: number): Outcome[] {
  const out: Outcome[] = [];
  const counts = [0, 0, 0, 0, 0, 0];
  const total = 6 ** n;
  const rec = (i: number, left: number) => {
    if (i === 5) {
      counts[5] = left;
      let ways = FACT[n]!;
      for (const c of counts) ways /= FACT[c]!;
      out.push({ counts: [...counts], p: ways / total });
      return;
    }
    for (let c = 0; c <= left; c++) {
      counts[i] = c;
      rec(i + 1, left - c);
    }
  };
  rec(0, n);
  return out;
}

const OUTCOMES: Outcome[][] = Array.from({ length: DICE + 1 }, (_, n) => outcomesFor(n));

const round = (x: number) => Math.round(x * 1000) / 1000;
const round4 = (x: number) => Math.round(x * 10000) / 10000;

class Solver {
  private readonly memo = new Map<number, number>();
  private readonly grill: number[];
  private readonly opp: Set<number>;
  readonly bustValue: number;
  private readonly stealBonus: number;

  constructor(grill: readonly number[], opp: readonly number[], myTop: number | undefined, stealBonus: number) {
    this.grill = [...new Set(grill)].sort((a, b) => b - a);
    this.opp = new Set(opp);
    this.bustValue = myTop !== undefined ? -tileWorms(myTop) : 0;
    this.stealBonus = stealBonus;
  }

  /** The best tile to take with this sum, if a worm is kept and a tile is reachable. */
  stop(mask: number, sum: number): StopChoice | undefined {
    if (!(mask & WORM_BIT)) return undefined;
    let best: StopChoice | undefined;
    const g = this.grill.find((t) => t <= sum);
    if (g !== undefined) best = { tile: g, from: 'grill', worms: tileWorms(g), value: tileWorms(g) };
    if (sum >= 21 && sum <= 36 && this.opp.has(sum)) {
      const w = tileWorms(sum);
      const v = w * (1 + this.stealBonus);
      if (!best || v > best.value) best = { tile: sum, from: 'opponent', worms: w, value: v };
    }
    return best;
  }

  /** Expected value of rolling `n` dice from (mask, sum). */
  roll(mask: number, n: number, sum: number): number {
    let ev = 0;
    for (const o of OUTCOMES[n]!) ev += o.p * this.bestKeep(mask, n, sum, o.counts);
    return ev;
  }

  /** Chance a roll of `n` dice shows no new face. */
  bustChance(mask: number, n: number): number {
    let p = 0;
    for (const o of OUTCOMES[n]!) {
      if (!o.counts.some((c, i) => c > 0 && !(mask & (1 << i)))) p += o.p;
    }
    return p;
  }

  private bestKeep(mask: number, n: number, sum: number, counts: readonly number[]): number {
    let best = -Infinity;
    for (let i = 0; i < 6; i++) {
      const c = counts[i]!;
      if (c === 0 || mask & (1 << i)) continue;
      const v = this.value(mask | (1 << i), n - c, sum + c * faceValue(i + 1));
      if (v > best) best = v;
    }
    return best === -Infinity ? this.bustValue : best;
  }

  /** Value of having kept `mask` with `n` dice left and `sum` so far, playing on optimally. */
  value(mask: number, n: number, sum: number): number {
    const key = (mask * 16 + n) * 64 + sum;
    const hit = this.memo.get(key);
    if (hit !== undefined) return hit;
    const s = this.stop(mask, sum);
    let v = s ? s.value : -Infinity;
    if (n > 0) v = Math.max(v, this.roll(mask, n, sum));
    if (v === -Infinity) v = this.bustValue;
    this.memo.set(key, v);
    return v;
  }
}

function keptState(kept: readonly number[]): { mask: number; sum: number } {
  let mask = 0;
  let sum = 0;
  for (const f of kept) {
    assertFace(f);
    mask |= bit(f);
    sum += faceValue(f);
  }
  return { mask, sum };
}

function decide(stop: StopChoice | undefined, rollEv: number | undefined, bustValue: number) {
  const stopV = stop ? stop.value : -Infinity;
  const rollV = rollEv ?? -Infinity;
  if (stopV === -Infinity && rollV === -Infinity) return { then: 'bust' as const, ev: bustValue };
  // Ties go to stopping: a sure tile over an equal gamble.
  if (rollV > stopV + EPS) return { then: 'roll' as const, ev: rollV };
  return { then: 'stop' as const, ev: stopV };
}

const faceName = (f: number) => (f === WORM ? 'worm' : String(f));

/** Exact advice for one Pickomino decision. */
export function advisePickomino(input: PickominoInput): PickominoAdvice {
  const kept = input.kept ?? [];
  if (kept.length > DICE) throw new PickominoInputError(`At most ${DICE} dice can be kept, got ${kept.length}.`);
  const { mask, sum } = keptState(kept);
  for (const t of input.grill) assertTile(t);
  const opp = input.opponent_tops ?? [];
  for (const t of opp) assertTile(t);
  if (input.my_top !== undefined) assertTile(input.my_top);
  const stealBonus = input.steal_bonus ?? 1;
  if (!Number.isFinite(stealBonus) || stealBonus < 0) throw new PickominoInputError('steal_bonus must be 0 or more.');
  const solver = new Solver(input.grill, opp, input.my_top, stealBonus);
  const diceLeft = DICE - kept.length;
  const base = { sum_kept: sum, dice_left: diceLeft, has_worm: !!(mask & WORM_BIT), bust_value: solver.bustValue };

  if (input.roll === undefined) {
    const stop = solver.stop(mask, sum);
    const rollEv = diceLeft > 0 ? solver.roll(mask, diceLeft, sum) : undefined;
    const bustChance = diceLeft > 0 ? solver.bustChance(mask, diceLeft) : undefined;
    const d = decide(stop, rollEv, solver.bustValue);
    const recommendation =
      d.then === 'stop'
        ? `Stop and take tile ${stop!.tile}${stop!.from === 'opponent' ? ' from an opponent' : ''}.`
        : d.then === 'roll'
          ? `Roll the ${diceLeft} remaining ${diceLeft === 1 ? 'die' : 'dice'}.`
          : 'No tile can be taken and no dice are left: this turn is a bust.';
    return {
      ...base,
      options: [],
      bust: d.then === 'bust',
      ...(stop ? { stop } : {}),
      ...(rollEv !== undefined ? { roll_ev: round(rollEv) } : {}),
      ...(bustChance !== undefined ? { bust_chance_next_roll: round4(bustChance) } : {}),
      then: d.then,
      expected_value: round(d.ev),
      recommendation,
    };
  }

  const roll = input.roll;
  for (const f of roll) assertFace(f);
  if (roll.length + kept.length !== DICE) {
    throw new PickominoInputError(
      `The roll (${roll.length} dice) plus the kept dice (${kept.length}) must make ${DICE}.`,
    );
  }
  const options: KeepOption[] = [];
  for (const face of FACES) {
    const count = roll.filter((f) => f === face).length;
    if (count === 0 || mask & bit(face)) continue;
    const m = mask | bit(face);
    const s = sum + count * faceValue(face);
    const n = diceLeft - count;
    const stop = solver.stop(m, s);
    const rollEv = n > 0 ? solver.roll(m, n, s) : undefined;
    const d = decide(stop, rollEv, solver.bustValue);
    options.push({
      face,
      count,
      new_sum: s,
      dice_left: n,
      has_worm: !!(m & WORM_BIT),
      ...(stop ? { stop } : {}),
      ...(rollEv !== undefined ? { roll_ev: round(rollEv), bust_chance_next_roll: round4(solver.bustChance(m, n)) } : {}),
      then: d.then,
      expected_value: round(d.ev),
    });
  }
  options.sort((a, b) => b.expected_value - a.expected_value || b.new_sum - a.new_sum);
  const best = options[0];
  if (!best) {
    return {
      ...base,
      options,
      bust: true,
      expected_value: round(solver.bustValue),
      recommendation: 'Bust: every face in this roll is already kept.',
    };
  }
  const then =
    best.then === 'stop'
      ? `then stop and take tile ${best.stop!.tile}${best.stop!.from === 'opponent' ? ' from an opponent' : ''}`
      : best.then === 'roll'
        ? `then roll the ${best.dice_left} remaining ${best.dice_left === 1 ? 'die' : 'dice'}`
        : 'then the turn busts anyway (no tile can be taken)';
  return {
    ...base,
    options,
    best,
    bust: false,
    expected_value: best.expected_value,
    recommendation: `Keep the ${best.count} × ${faceName(best.face)}, ${then}.`,
  };
}
