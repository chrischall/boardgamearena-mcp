// 6 nimmt! advisor — pure maths, no BGA state.
//
// Rules modelled (the standard game; BGA's "professional" variant, where a card
// may also go on the left of a row, is NOT modelled):
// - 104 cards; four rows on the table. Each turn every player picks a card at
//   once; they are placed from lowest to highest.
// - A card goes on the row whose last card is the highest below it. The sixth
//   card in a row takes the five already there (their bullheads count against
//   the player) and starts the row afresh.
// - A card below every row's last card takes a row of the player's choice.
// - Bullheads: 55 is 7; multiples of 11 are 5, of 10 are 3, of 5 are 2; the rest 1.
//
// Scoring a card: the chance that it takes a row this turn, times the bullheads
// it would take. Opponents are each assumed to play one card drawn uniformly
// from the cards not yet seen (not in your hand, not on the table, not in
// `seen`). Every opponent card between a row's last card and yours lands on
// that row first, so your card is the sixth when at least (5 - row length) of
// them fall in that gap. A low card is charged the cheapest row. What a card
// leaves for later turns, and opponents' low cards resetting a row, are not
// modelled.

export const CARDS = 104;

export class SechsnimmtInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SechsnimmtInputError';
  }
}

function assertCard(c: number): void {
  if (!Number.isInteger(c) || c < 1 || c > CARDS) throw new SechsnimmtInputError(`A card must be 1-${CARDS}, got ${c}.`);
}

/** The bullheads (penalty points) on a card. */
export function bullheads(card: number): number {
  assertCard(card);
  if (card === 55) return 7;
  if (card % 11 === 0) return 5;
  if (card % 10 === 0) return 3;
  if (card % 5 === 0) return 2;
  return 1;
}

const sum = (xs: readonly number[]) => xs.reduce((t, x) => t + x, 0);
const rowHeads = (row: readonly number[]) => sum(row.map(bullheads));
const last = (row: readonly number[]) => row[row.length - 1]!;

export type Placement =
  /** The card goes on `row` (1-4), which then holds `length` cards. */
  | { kind: 'row'; row: number; length: number }
  /** The card is the sixth on `row` and takes the `heads` bullheads there. */
  | { kind: 'sixth'; row: number; heads: number }
  /** The card is below every row: it takes a row of your choice. */
  | { kind: 'low' };

/** Where a card goes if it is played on these rows now. */
export function placement(card: number, rows: readonly (readonly number[])[]): Placement {
  assertCard(card);
  let best = -1;
  rows.forEach((r, i) => {
    if (last(r) < card && (best < 0 || last(r) > last(rows[best]!))) best = i;
  });
  if (best < 0) return { kind: 'low' };
  const r = rows[best]!;
  if (r.length >= 5) return { kind: 'sixth', row: best + 1, heads: rowHeads(r) };
  return { kind: 'row', row: best + 1, length: r.length + 1 };
}

/** The row (1-4) with the fewest bullheads — the one to take. Ties go to the first. */
export function cheapestRow(rows: readonly (readonly number[])[]): { row: number; heads: number } {
  let best = 0;
  rows.forEach((r, i) => {
    if (rowHeads(r) < rowHeads(rows[best]!)) best = i;
  });
  return { row: best + 1, heads: rowHeads(rows[best]!) };
}

export interface SechsnimmtInput {
  /** Your hand (card numbers 1-104). */
  hand: readonly number[];
  /** The four rows on the table, each oldest card first. */
  rows: readonly (readonly number[])[];
  /** Players at the table, you included (2-10). */
  players: number;
  /** Cards already played and gone from the table this round (they cannot be in an opponent's hand). */
  seen?: readonly number[];
}

export interface CardAdvice {
  card: number;
  /** `row`: goes on a row; `sixth`: certainly takes it; `low`: below every row, takes the cheapest. */
  takes: 'none' | 'sixth' | 'low' | 'maybe';
  /** The row (1-4) the card goes on, or the row a low card takes. */
  row: number;
  /** The chance this card takes a row this turn (0-1). */
  take_chance: number;
  /** take_chance × the bullheads it would take. */
  expected_heads: number;
}

export interface SechsnimmtAdvice {
  /** Every card in your hand, best (fewest expected bullheads) first. */
  cards: CardAdvice[];
  best: CardAdvice;
  recommendation: string;
}

/** P(at least `need` of `k` independent draws hit, each with chance p). */
function atLeast(need: number, k: number, p: number): number {
  if (need <= 0) return 1;
  if (need > k || p <= 0) return 0;
  let below = 0;
  let c = 1; // C(k, i)
  for (let i = 0; i < need; i++) {
    below += c * p ** i * (1 - p) ** (k - i);
    c = (c * (k - i)) / (i + 1);
  }
  return Math.max(0, Math.min(1, 1 - below));
}

const round = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d;

export function adviseSechsnimmt(input: SechsnimmtInput): SechsnimmtAdvice {
  const { hand, rows, players } = input;
  if (hand.length < 1 || hand.length > 10) throw new SechsnimmtInputError(`A hand holds 1-10 cards, got ${hand.length}.`);
  if (rows.length !== 4 || rows.some((r) => r.length < 1 || r.length > 5)) {
    throw new SechsnimmtInputError('There must be four rows of 1-5 cards each.');
  }
  if (!Number.isInteger(players) || players < 2 || players > 10) {
    throw new SechsnimmtInputError(`Players must be 2-10, got ${players}.`);
  }
  const onTable = rows.flat();
  const all = [...hand, ...onTable, ...(input.seen ?? [])];
  all.forEach(assertCard);
  const known = new Set(all);
  if (known.size !== all.length) {
    throw new SechsnimmtInputError('A card appears twice across your hand, the rows and the cards seen.');
  }
  const unseen: number[] = [];
  for (let c = 1; c <= CARDS; c++) if (!known.has(c)) unseen.push(c);
  const opponents = players - 1;
  const low = cheapestRow(rows);

  const cards = hand.map((card): CardAdvice => {
    const p = placement(card, rows);
    if (p.kind === 'low') return { card, takes: 'low', row: low.row, take_chance: 1, expected_heads: low.heads };
    if (p.kind === 'sixth') return { card, takes: 'sixth', row: p.row, take_chance: 1, expected_heads: p.heads };
    const row = rows[p.row - 1]!;
    const gap = unseen.filter((c) => c > last(row) && c < card);
    const need = 5 - row.length; // opponent cards that must land first to make yours the sixth
    const chance = unseen.length > 0 ? atLeast(need, opponents, gap.length / unseen.length) : 0;
    const meanGap = gap.length > 0 ? sum(gap.map(bullheads)) / gap.length : 0;
    const heads = rowHeads(row) + need * meanGap; // the row, plus the cards that landed in front of yours
    return {
      card,
      takes: chance > 0 ? 'maybe' : 'none',
      row: p.row,
      take_chance: round(chance),
      expected_heads: round(chance * heads),
    };
  });
  // Fewest expected bullheads; then the closest fit (the card that blocks least); then the lower card.
  const fit = (c: CardAdvice) => (c.takes === 'low' ? CARDS : c.card - last(rows[c.row - 1]!));
  cards.sort((a, b) => a.expected_heads - b.expected_heads || fit(a) - fit(b) || a.card - b.card);
  const best = cards[0]!;
  const why =
    best.takes === 'low'
      ? `it is below every row, so it takes row ${best.row} (${low.heads} bullheads), the cheapest`
      : best.takes === 'sixth'
        ? `every card takes a row; this one costs least (${best.expected_heads} bullheads)`
        : best.take_chance === 0
          ? `it goes safely on row ${best.row}`
          : `it goes on row ${best.row} with a ${Math.round(best.take_chance * 100)}% chance of being the sixth card`;
  return { cards, best, recommendation: `Play ${best.card}: ${why}.` };
}

type GdRec = Record<string, unknown>;
const recOf = (v: unknown): GdRec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as GdRec) : {});
/** PHP's map-or-list: an object as is, a list keyed by index. */
const assoc = (v: unknown): GdRec => (Array.isArray(v) ? Object.fromEntries(v.map((x, i) => [String(i), x])) : recOf(v));

export interface SechsnimmtPosition {
  /** The four rows, oldest card first. */
  rows: number[][];
  /** The viewer's hand, ascending, with each card's id (what actCardSelect sends). */
  hand: Array<{ card: number; id: string }>;
  players: number;
  /** The professional variant (a card may go on either end of a row): not modelled by the advisor. */
  professional: boolean;
}

export function sechsnimmtPosition(gd: Record<string, unknown>): SechsnimmtPosition {
  const rows = [1, 2, 3, 4].map((n) => {
    // PHP sends rows 1-4 as a map keyed 1-4, or, keyed 0-3, as a list.
    const raw = Array.isArray(gd.table) ? (gd.table as unknown[])[n - 1] : recOf(gd.table)[String(n)];
    const cards = Object.values(assoc(raw)).map(recOf);
    return cards
      .sort((a, b) => Number(a.location_arg) - Number(b.location_arg))
      .map((c) => Number(c.type_arg))
      .filter((c) => Number.isInteger(c));
  });
  const hand = Object.values(assoc(gd.hand))
    .map(recOf)
    .map((c) => ({ card: Number(c.type_arg), id: String(c.id) }))
    .filter((c) => Number.isInteger(c.card))
    .sort((a, b) => a.card - b.card);
  return {
    rows,
    hand,
    players: Object.keys(assoc(gd.players)).length,
    professional: Number(gd.professional) > 1,
  };
}
