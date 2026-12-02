// Heat: Pedal to the Metal: an advisor that plays by the corner rule.
//
// From the rules (bga_game_rules heat, the wiki's Gamehelpheat):
// - Gear = how many cards you play; shift up or down one gear free, two for 1 Heat.
// - Speed = the cards' total; Stress cards flip a random basic card (1-4).
// - Crossing a Corner Line at a Speed over its limit costs Heat equal to the difference,
//   corner by corner. If you cannot pay, you SPIN OUT: back before that corner, gear 1,
//   and 1 Stress card (2 if you were in gear 3 or 4) added to your hand.
// - Heat comes back only by Cooldown (low gears, some cards, adrenaline).
// From the tips (Tips_heat): plan a few turns ahead; don't arrive at a tight corner in a
// high gear; get Stress out of the hand when it is safe.
//
// What BGA hands us: args._private.{gear, cards, speeds (a number, or the possible values
// of a Stress card), cells (the path ahead: cells[s] = where speed s lands)}; the car's
// engine (Heat left) on its constructor; circuitDatas.corners {<position>: {speed, sector:
// [cells from that corner line to the next]}}. Entering another corner's sector = crossing
// that corner's line.

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});

export interface HeatCard {
  id: number;
  /** The speeds it may give: one value, or each a Stress card may flip to. */
  values: number[];
}

export interface HeatPosition {
  gear: number;
  /** Heat cards left in the engine. */
  heat: number;
  cards: HeatCard[];
  /** cells[s] = the cell speed s lands on (cells[0] = where the car is). */
  path: number[];
  sectorOf: Map<number, number>;
  limits: Record<number, number>;
}

export interface CornerCrossing {
  corner: number;
  limit: number;
  /** The speed at which the car crosses it (the first step into its sector). */
  steps: number;
}

export function heatPosition(gd: Rec, actor: string): HeatPosition {
  const priv = rec(rec(rec(gd.gamestate).args)._private);
  const car = Object.values(rec(gd.constructors)).map(rec).find((c) => String(c.pId) === actor) ?? {};
  const speeds = rec(priv.speeds);
  const sectorOf = new Map<number, number>();
  const limits: Record<number, number> = {};
  for (const [pos, c] of Object.entries(rec(rec(gd.circuitDatas).corners))) {
    const corner = Number(pos);
    limits[corner] = Number(rec(c).speed);
    for (const cell of (rec(c).sector as unknown[] | undefined) ?? []) sectorOf.set(Number(cell), corner);
  }
  const ids = Array.isArray(priv.cards) ? priv.cards.map(Number) : [];
  return {
    gear: Number(priv.gear ?? car.gear ?? 1),
    heat: Object.keys(rec(car.engine)).length,
    cards: ids.map((id) => {
      const v = speeds[String(id)];
      return { id, values: Array.isArray(v) ? v.map(Number) : [Number(v ?? 0)] };
    }),
    path: Array.isArray(priv.cells) ? priv.cells.map(Number) : [],
    sectorOf,
    limits,
  };
}

/** The corner lines a move of `speed` crosses, in order (as far as the path BGA gave reaches). */
export function cornersCrossed(p: HeatPosition, speed: number): CornerCrossing[] {
  const out: CornerCrossing[] = [];
  for (let i = 1; i <= Math.min(speed, p.path.length - 1); i++) {
    const before = p.sectorOf.get(p.path[i - 1]!);
    const now = p.sectorOf.get(p.path[i]!);
    if (now !== undefined && now !== before) out.push({ corner: now, limit: p.limits[now]!, steps: i });
  }
  return out;
}

export interface HeatPlan {
  card_ids: number[];
  /** The gear this plan puts the car in (= the number of cards). */
  gear: number;
  min_speed: number;
  max_speed: number;
  expected_speed: number;
  /** The chance a Stress card's flip makes the car spin out. */
  spin_chance: number;
  /** The most Heat it can cost (gear shift + corners) when it does not spin out. */
  heat_cost: number;
  corners: CornerCrossing[];
  score: number;
}

/** Each total speed and its chance, for a set of cards (Stress flips are uniform). */
function distribution(cards: HeatCard[]): Map<number, number> {
  let d = new Map<number, number>([[0, 1]]);
  for (const c of cards) {
    const next = new Map<number, number>();
    for (const [s, p] of d) for (const v of c.values) next.set(s + v, (next.get(s + v) ?? 0) + p / c.values.length);
    d = next;
  }
  return d;
}

function* combinations<T>(items: T[], k: number, from = 0, acc: T[] = []): Generator<T[]> {
  if (acc.length === k) {
    yield acc;
    return;
  }
  for (let i = from; i <= items.length - (k - acc.length); i++) yield* combinations(items, k, i + 1, [...acc, items[i]!]);
}

const SPIN_COST = 10;

function scorePlan(p: HeatPosition, cards: HeatCard[], gear: number): HeatPlan {
  const shift = Math.abs(gear - p.gear) === 2 ? 1 : 0;
  // Heat is worth more the less is left: a spent engine turns every tight corner into a spin-out risk.
  const heatValue = p.heat - shift <= 1 ? 2 : 1.2;
  let score = 0;
  let spin = 0;
  let worstCost = shift;
  let expected = 0;
  const dist = distribution(cards);
  const speeds = [...dist.keys()];
  const stressAdded = gear >= 3 ? 2 : 1;
  for (const [s, chance] of dist) {
    expected += s * chance;
    let left = p.heat - shift;
    let cost = shift;
    let spunAt: CornerCrossing | undefined;
    for (const c of cornersCrossed(p, s)) {
      const over = Math.max(0, s - c.limit);
      if (over > left) {
        spunAt = c;
        break;
      }
      left -= over;
      cost += over;
    }
    if (spunAt) {
      spin += chance;
      score += chance * (spunAt.steps - 1 - SPIN_COST - 3 * stressAdded);
      continue;
    }
    worstCost = Math.max(worstCost, cost);
    // Look one turn ahead: next turn the car can shift down one gear (two for 1 of the Heat left)
    // and plays at least one speed per card. Arriving in a high gear just before a tight corner
    // forces Heat over it, and with too little Heat left that is a spin-out next turn.
    const next = cornersCrossed(p, p.path.length - 1).find((c) => c.steps > s);
    let ahead = 0;
    if (next) {
      const spaces = next.steps - s - 1;
      const options = [
        { gear: Math.max(1, gear - 1), shift: 0 },
        ...(left >= 1 && gear - 2 >= 1 ? [{ gear: gear - 2, shift: 1 }] : []),
      ];
      ahead = Math.min(
        ...options.map((o) => {
          if (o.gear <= spaces) return o.shift * heatValue; // can stay short of the line
          const forced = Math.max(0, o.gear - next.limit) + o.shift;
          return forced > left ? SPIN_COST + 3 * (o.gear >= 3 ? 2 : 1) : forced * heatValue;
        }),
      );
    }
    score += chance * (s - heatValue * cost - ahead);
  }
  // Tips: get Stress out of the hand when it is safe to.
  score += 0.3 * cards.filter((c) => c.values.length > 1).length;
  return {
    card_ids: cards.map((c) => c.id),
    gear,
    min_speed: Math.min(...speeds),
    max_speed: Math.max(...speeds),
    expected_speed: Math.round(expected * 100) / 100,
    spin_chance: Math.round(spin * 1000) / 1000,
    heat_cost: worstCost,
    corners: cornersCrossed(p, Math.max(...speeds)),
    score: Math.round(score * 100) / 100,
  };
}

export interface HeatPlanAdvice {
  best: HeatPlan;
  alternatives: HeatPlan[];
  recommendation: string;
}

/** The cards to plan: every legal gear (±1 free, ±2 for 1 Heat) and every hand of that size, scored. */
export function adviseHeatPlan(p: HeatPosition): HeatPlanAdvice {
  const plans: HeatPlan[] = [];
  for (let gear = Math.max(1, p.gear - 2); gear <= Math.min(4, p.gear + 2); gear++) {
    if (Math.abs(gear - p.gear) === 2 && p.heat < 1) continue;
    if (gear > p.cards.length) continue;
    for (const cards of combinations(p.cards, gear)) plans.push(scorePlan(p, cards, gear));
  }
  if (plans.length === 0) throw new Error('No legal plan: the hand has no playable cards.');
  plans.sort((a, b) => b.score - a.score || a.spin_chance - b.spin_chance || b.expected_speed - a.expected_speed);
  const best = plans[0]!;
  const corner = best.corners[0];
  const why =
    `Gear ${best.gear}, speed ${best.min_speed === best.max_speed ? best.min_speed : `${best.min_speed}-${best.max_speed}`}` +
    (corner ? `, crossing the limit-${corner.limit} corner` : ', no corner line in reach') +
    (best.heat_cost ? `, up to ${best.heat_cost} Heat of the ${p.heat} left` : '') +
    (best.spin_chance ? `; ${Math.round(best.spin_chance * 100)}% spin-out chance from Stress flips (the least of any plan)` : '; no spin-out risk') +
    '.';
  return { best, alternatives: plans.slice(1, 4), recommendation: why };
}

/** chooseSpeed: of the offered moves, the one costing least Heat, then the furthest. */
export function chooseSpeed(args: Rec): { speed: number; choice: unknown } {
  const opts = Object.entries(rec(args.speeds)).map(([s, o]) => ({ s: Number(s), cost: Number(rec(o).heatCosts ?? 0), choice: (rec(o).choices as unknown[] | undefined)?.[0] }));
  opts.sort((a, b) => a.cost - b.cost || b.s - a.s);
  const o = opts[0];
  if (!o) throw new Error('No speed is offered.');
  return { speed: o.s, choice: o.choice };
}

/** Slipstream: the furthest that adds no Heat (slipstreaming over a corner line still pays at your Speed). */
export function chooseSlipstream(args: Rec): number {
  const cur = Number(args.currentHeatCost ?? 0);
  const costs = rec(args.heatCosts);
  const ok = Object.keys(rec(args.speeds))
    .map(Number)
    .filter((s) => s > 0 && Number(costs[String(s)] ?? cur) <= cur);
  return ok.length ? Math.max(...ok) : 0;
}

const SPEED_SYMBOLS = new Set(['adrenaline', 'accelerate', 'boost', 'heated-boost', 'direct']);

export type ReactChoice = { symbol: string; entries: string[]; n: number } | { pass: true } | { cry: true };

/** React: mandatory symbols, Cooldown and Reduce Stress always; a speed symbol only if it costs no extra Heat. */
export function chooseReact(args: Rec, heat: number): ReactChoice {
  const cur = Number(args.currentHeatCost ?? 0);
  const open = Object.entries(rec(args.symbols))
    .map(([symbol, v]) => ({ symbol, v: rec(v) }))
    .filter(({ v }) => !v.used && v.doable !== false);
  const take = ({ symbol, v }: { symbol: string; v: Rec }) => ({ symbol, entries: Object.keys(rec(v.entries)), n: Number(v.max ?? 1) || 1 });
  const costAfter = (v: Rec, n: number) => Object.values(rec(rec(v.heatCosts)[String(n)])).reduce<number>((a, b) => a + Number(b), 0);
  const mandatory = open.find(({ v }) => v.mandatory);
  if (mandatory) return take(mandatory);
  for (const name of ['cooldown', 'reduce']) {
    const s = open.find((o) => o.symbol === name);
    if (s) return take(s);
  }
  for (const s of open.filter((o) => SPEED_SYMBOLS.has(o.symbol))) {
    const boost = s.symbol === 'boost' || s.symbol === 'heated-boost';
    if (boost && heat < 3) continue; // a Boost spends Heat; keep it for the corners
    // A Boost's heatCosts are keyed by the value its card may flip (1-4), not by how many entries are
    // sent: check the worst flip (4); take() still sends the entry count the state offers (max).
    const n = boost ? 4 : Number(s.v.max ?? 1) || 1;
    if (!s.v.heatCosts || costAfter(s.v, n) <= cur) return take(s);
  }
  return args.canPass === false ? { cry: true } : { pass: true };
}
