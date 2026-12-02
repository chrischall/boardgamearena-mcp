// Can't Stop — board normalization and the advisor's maths.
//
// Wire facts (docs/BGA-API.md "Can't Stop", verified live 2026-12-01 against the
// captures in docs/recon/cantstop-*.json):
// - gamedatas `columns` = {column: {playerId | "0": height}}; key "0" is the
//   neutral (this-turn) climbers. PHP sends a column whose only key is "0" as a
//   list (`["8"]` = {"0":"8"}), and no markers at all as `[]` — phpAssoc.
// - Height counts DOWN toward the top: steps climbed = length − height, and
//   height 0 = the top (a player there has won the column).
// - States: diceChoice (5, args {dice, possibleMoves}), continueChoice (3),
//   failConfirm (8). possibleMoves[i] = {"0":{move,dice:[a,b]},"1":{move,dice},
//   both}; column = sum of the pair; `both:true` is one choice sent as side 0.
// - `required_column_count` columns win the game.
//
// Everything here is pure: no I/O, no BGA field read that docs/BGA-API.md does not list.

import { phpAssoc } from '../client.js';
import { stateName } from '../tables.js';

type Rec = Record<string, unknown>;

const asRec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const str = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : undefined;
const int = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^-?\d+$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isInteger(n) ? n : undefined;
};

/** Steps from the bottom to the top of each column. */
export const COLUMN_LENGTHS: Readonly<Record<number, number>> = {
  2: 3, 3: 5, 4: 7, 5: 9, 6: 11, 7: 13, 8: 11, 9: 9, 10: 7, 11: 5, 12: 3,
};

export const COLUMNS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;

/** Rule-of-28 weight per step in each column (7 → 1 … 2/12 → 6). */
export const RULE_OF_28_WEIGHTS: Readonly<Record<number, number>> = {
  2: 6, 3: 5, 4: 4, 5: 3, 6: 2, 7: 1, 8: 2, 9: 3, 10: 4, 11: 5, 12: 6,
};

const MAX_CLIMBERS = 3;
const ROLLS = 1296;

/**
 * The active player's turn, in steps from the bottom:
 * `climbers` = the neutral climbers' positions, `base` = the active player's
 * saved markers, `blocked` = columns someone has won, `wonByActive` = columns
 * the active player has already won.
 */
export interface TurnState {
  climbers: Record<number, number>;
  base: Record<number, number>;
  blocked: number[];
  wonByActive: number;
  requiredColumns: number;
}

export interface ColumnView {
  column: number;
  length: number;
  /** Your saved marker's steps from the bottom (0 = none). */
  mine_steps: number;
  /** Steps still to climb from your saved marker. */
  remaining_for_me: number;
  /** The neutral climber's steps this turn (0 = none) — it belongs to the active player. */
  neutral_steps: number;
  opponents: Array<{ id: string; name?: string; steps: number }>;
  /** The player id that has won (reached the top of) this column. */
  won_by?: string;
}

export interface Board {
  columns: ColumnView[];
  required_column_count: number;
  active_player?: string;
  won: { mine: number[]; opponents: Record<string, number[]> };
  /** The active player's turn state. */
  turn: TurnState;
  /** The furthest any player other than the active one has climbed, per column. */
  opponentSteps: Record<number, number>;
}

const stepsOf = (column: number, height: unknown): number | undefined => {
  const h = int(height);
  if (h === undefined) return undefined;
  const len = COLUMN_LENGTHS[column]!;
  return Math.max(0, Math.min(len, len - h));
};

/** Normalize Can't Stop gamedatas into per-column steps, from `me`'s side and the active player's. */
export function normalizeBoard(gd: Rec, me: string | undefined): Board {
  const raw = phpAssoc(gd.columns);
  const names: Record<string, string> = {};
  for (const [id, p] of Object.entries(phpAssoc(gd.players))) {
    const n = str(asRec(p).name);
    if (n !== undefined) names[id] = n;
  }
  const active = str(asRec(gd.gamestate).active_player);
  const required = int(gd.required_column_count) ?? 3;
  const turn: TurnState = { climbers: {}, base: {}, blocked: [], wonByActive: 0, requiredColumns: required };
  const opponentSteps: Record<number, number> = {};
  const won: Board['won'] = { mine: [], opponents: {} };

  const columns = COLUMNS.map((column): ColumnView => {
    const len = COLUMN_LENGTHS[column]!;
    const markers = phpAssoc(raw[String(column)]);
    let mine = 0;
    let neutral = 0;
    let wonBy: string | undefined;
    const opponents: ColumnView['opponents'] = [];
    for (const [who, height] of Object.entries(markers)) {
      const steps = stepsOf(column, height);
      if (steps === undefined) continue;
      if (who === '0') {
        neutral = steps;
        continue;
      }
      if (steps === len) wonBy = who;
      if (who === me) mine = steps;
      else opponents.push({ id: who, ...(names[who] !== undefined ? { name: names[who] } : {}), steps });
      if (active !== undefined && who === active) turn.base[column] = steps;
      else opponentSteps[column] = Math.max(opponentSteps[column] ?? 0, steps);
    }
    if (neutral > 0) turn.climbers[column] = neutral;
    if (wonBy !== undefined) {
      turn.blocked.push(column);
      if (wonBy === active) turn.wonByActive++;
      if (wonBy === me) won.mine.push(column);
      else (won.opponents[wonBy] ??= []).push(column);
    }
    return {
      column,
      length: len,
      mine_steps: mine,
      remaining_for_me: len - mine,
      neutral_steps: neutral,
      opponents,
      ...(wonBy !== undefined ? { won_by: wonBy } : {}),
    };
  });

  return {
    columns,
    required_column_count: required,
    ...(active !== undefined ? { active_player: active } : {}),
    won,
    turn,
    opponentSteps,
  };
}

// ---------------------------------------------------------------------------
// Moves

/** One choice on a roll, in BGA's own terms. */
export interface DiceOption {
  combo_id: number;
  combo_side: 0 | 1;
  /** The column(s) a climber moves up, in order (a doubled column appears twice). */
  columns: number[];
  /** True when the pairing moves both sums (sent as side 0). */
  both: boolean;
}

/** Where a climber in `column` would stand, or undefined when it cannot move there. */
function stepTo(state: TurnState, climbers: Record<number, number>, column: number): number | undefined {
  if (state.blocked.includes(column)) return undefined;
  const len = COLUMN_LENGTHS[column];
  if (len === undefined) return undefined;
  const at = climbers[column];
  if (at !== undefined) return at < len ? at + 1 : undefined;
  if (Object.keys(climbers).length >= MAX_CLIMBERS) return undefined;
  return Math.min(len, (state.base[column] ?? 0) + 1);
}

/** Apply column moves in order; undefined when any step is illegal. */
export function applyMove(state: TurnState, columns: readonly number[]): Record<number, number> | undefined {
  const climbers = { ...state.climbers };
  for (const c of columns) {
    const to = stepTo(state, climbers, c);
    if (to === undefined) return undefined;
    climbers[c] = to;
  }
  return climbers;
}

/** The three pairings of four dice, as BGA orders them. */
const PAIRINGS: ReadonlyArray<readonly [readonly [number, number], readonly [number, number]]> = [
  [[0, 1], [2, 3]],
  [[0, 2], [1, 3]],
  [[0, 3], [1, 2]],
];

/** Every legal choice on a roll, in BGA's possibleMoves shape (see {@link optionsFromPossibleMoves}). */
export function legalOptions(dice: readonly number[], state: TurnState): DiceOption[] {
  const out: DiceOption[] = [];
  PAIRINGS.forEach(([p, q], combo_id) => {
    const a = dice[p[0]]! + dice[p[1]]!;
    const b = dice[q[0]]! + dice[q[1]]!;
    if (applyMove(state, [a, b]) || applyMove(state, [b, a])) {
      out.push({ combo_id, combo_side: 0, columns: applyMove(state, [a, b]) ? [a, b] : [b, a], both: true });
      return;
    }
    if (applyMove(state, [a])) out.push({ combo_id, combo_side: 0, columns: [a], both: false });
    if (applyMove(state, [b])) out.push({ combo_id, combo_side: 1, columns: [b], both: false });
  });
  return out;
}

/** BGA's `possibleMoves` (diceChoice args) as choices. */
export function optionsFromPossibleMoves(possibleMoves: unknown): DiceOption[] {
  const out: DiceOption[] = [];
  (Array.isArray(possibleMoves) ? possibleMoves : []).forEach((pm, combo_id) => {
    const m = asRec(pm);
    const side = (k: '0' | '1') => {
      const s = asRec(m[k]);
      const d = Array.isArray(s.dice) ? s.dice.map((x) => int(x) ?? 0) : [];
      return { move: s.move === true, column: d.reduce((x, y) => x + y, 0) };
    };
    const s0 = side('0');
    const s1 = side('1');
    if (m.both === true) {
      out.push({ combo_id, combo_side: 0, columns: [s0.column, s1.column], both: true });
      return;
    }
    if (s0.move) out.push({ combo_id, combo_side: 0, columns: [s0.column], both: false });
    if (s1.move) out.push({ combo_id, combo_side: 1, columns: [s1.column], both: false });
  });
  return out;
}

// ---------------------------------------------------------------------------
// Odds

/** Every ordered roll of four dice (6^4 = 1296). */
const ALL_ROLLS: ReadonlyArray<readonly number[]> = (() => {
  const rolls: number[][] = [];
  for (let a = 1; a <= 6; a++)
    for (let b = 1; b <= 6; b++)
      for (let c = 1; c <= 6; c++) for (let d = 1; d <= 6; d++) rolls.push([a, b, c, d]);
  return rolls;
})();

export interface BustOdds {
  bust_rolls: number;
  rolls: number;
  probability: number;
}

/** The exact chance the next roll busts (no legal choice), over all 1296 rolls. */
export function bustProbability(state: TurnState): BustOdds {
  let bust = 0;
  for (const r of ALL_ROLLS) if (legalOptions(r, state).length === 0) bust++;
  return { bust_rolls: bust, rolls: ROLLS, probability: bust / ROLLS };
}

/** Fraction-of-a-column progress the climbers hold above the saved markers. */
function progressFraction(state: TurnState, climbers: Record<number, number>): number {
  let f = 0;
  for (const [c, at] of Object.entries(climbers)) {
    const col = Number(c);
    f += (at - (state.base[col] ?? 0)) / COLUMN_LENGTHS[col]!;
  }
  return f;
}

/** Columns whose climber stands at the top. */
const toppedColumns = (climbers: Record<number, number>): number[] =>
  Object.entries(climbers)
    .filter(([c, at]) => at >= COLUMN_LENGTHS[Number(c)]!)
    .map(([c]) => Number(c))
    .sort((x, y) => x - y);

// ---------------------------------------------------------------------------
// Ranking

export interface RankedOption extends DiceOption {
  rank: number;
  label: string;
  score: number;
  /** Fraction of a column gained (Σ steps / column length). */
  progress: number;
  /** Climbers in use after this choice. */
  climbers_after: number;
  /** Exact chance the NEXT roll busts if you continue after this choice. */
  bust_after: number;
  tops_columns: number[];
  wins_game_if_you_stop: boolean;
  /** Other pairings that make exactly the same move. */
  same_move_as?: Array<{ combo_id: number; combo_side: 0 | 1 }>;
}

const BUST_WEIGHT = 0.5;
const TOP_BONUS = 0.5;
const FINISH_WEIGHT = 0.25;
const OPPONENT_DISCOUNT = 0.5;

const labelOf = (o: DiceOption): string =>
  o.columns.length === 2
    ? o.columns[0] === o.columns[1]
      ? `Progress twice on ${o.columns[0]}`
      : `Progress on ${o.columns[0]} and ${o.columns[1]}`
    : `Progress on ${o.columns[0]}`;

/**
 * Rank choices: progress (discounted where an opponent is near the top), a
 * bonus for nearing / reaching the top, minus the chance the next roll busts
 * after it (which favours fewer new climbers and the central columns). A choice
 * that wins the game if you stop next ranks first.
 */
export function rankOptions(
  options: readonly DiceOption[],
  state: TurnState,
  opponentSteps: Record<number, number>,
): RankedOption[] {
  const groups = new Map<string, DiceOption[]>();
  for (const o of options) {
    const key = [...o.columns].sort((x, y) => x - y).join(',');
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(o);
  }
  const scored = [...groups.values()].map((group): Omit<RankedOption, 'rank'> => {
    const o = group[0]!;
    const after = applyMove(state, o.columns) ?? { ...state.climbers };
    const next: TurnState = { ...state, climbers: after };
    let progress = 0;
    let value = 0;
    for (const c of new Set(o.columns)) {
      const len = COLUMN_LENGTHS[c]!;
      const gained = (after[c] ?? 0) - (state.climbers[c] ?? state.base[c] ?? 0);
      const frac = gained / len;
      progress += frac;
      const threat = (opponentSteps[c] ?? 0) / len;
      value += frac * (1 - OPPONENT_DISCOUNT * threat) + FINISH_WEIGHT * ((after[c] ?? 0) / len) ** 2 * frac;
    }
    const tops = toppedColumns(after).filter((c) => !toppedColumns(state.climbers).includes(c));
    const wins = state.wonByActive + toppedColumns(after).length >= state.requiredColumns;
    const bustAfter = bustProbability(next).probability;
    const score = (wins ? 100 : 0) + value + TOP_BONUS * tops.length - BUST_WEIGHT * bustAfter;
    return {
      ...o,
      label: labelOf(o),
      score: Math.round(score * 1000) / 1000,
      progress: Math.round(progress * 1000) / 1000,
      climbers_after: Object.keys(after).length,
      bust_after: Math.round(bustAfter * 10000) / 10000,
      tops_columns: tops,
      wins_game_if_you_stop: wins,
      ...(group.length > 1
        ? { same_move_as: group.slice(1).map((g) => ({ combo_id: g.combo_id, combo_side: g.combo_side })) }
        : {}),
    };
  });
  return scored.sort((a, b) => b.score - a.score).map((o, i) => ({ rank: i + 1, ...o }));
}

// ---------------------------------------------------------------------------
// Continue or stop

export interface RuleOf28 {
  score: number;
  says: 'continue' | 'stop';
  explanation: string;
}

/**
 * Michael Keller's "rule of 28": each climber scores its column's weight
 * (7 → 1, 6/8 → 2, 5/9 → 3, 4/10 → 4, 3/11 → 5, 2/12 → 6) per step it moved
 * this turn, plus once more for being placed. With all three climbers out:
 * +2 if all are on odd columns, −2 if all on even, +4 if all are on 7-or-lower
 * or all on 7-or-higher. Stop at 28 or more.
 */
export function ruleOf28(state: TurnState): RuleOf28 {
  const cols = Object.keys(state.climbers).map(Number);
  let score = 0;
  for (const c of cols) score += RULE_OF_28_WEIGHTS[c]! * (state.climbers[c]! - (state.base[c] ?? 0) + 1);
  if (cols.length === MAX_CLIMBERS) {
    if (cols.every((c) => c % 2 === 1)) score += 2;
    if (cols.every((c) => c % 2 === 0)) score -= 2;
    if (cols.every((c) => c <= 7) || cols.every((c) => c >= 7)) score += 4;
  }
  const says = cols.length === MAX_CLIMBERS && score >= 28 ? 'stop' : 'continue';
  return {
    score,
    says,
    explanation:
      cols.length < MAX_CLIMBERS
        ? `${score} — a climber is still free, so a bust is unlikely: the rule says keep rolling.`
        : `${score} ${score >= 28 ? '≥' : '<'} 28 with all three climbers out.`,
  };
}

export interface ContinueAdvice {
  recommendation: 'continue' | 'stop';
  reason: string;
  wins_game_if_you_stop: boolean;
  bust: BustOdds;
  /** Steps each climber holds above your saved marker — lost on a bust. */
  at_stake_steps: Record<number, number>;
  /** The same, as fractions of a column. */
  at_stake: number;
  /** Exact one-roll expectation (fractions of a column): Σ best gain on non-bust rolls ÷ 1296 − P(bust) × at stake. */
  expected_value_of_one_more_roll: number;
  rule_of_28: RuleOf28;
  signals_agree: boolean;
}

const round4 = (n: number) => Math.round(n * 10000) / 10000;

/** Continue or stop: exact one-roll expectation, with the rule of 28 as a second opinion. */
export function continueAdvice(state: TurnState): ContinueAdvice {
  const wins = state.wonByActive + toppedColumns(state.climbers).length >= state.requiredColumns;
  const bust = bustProbability(state);
  const atStakeSteps: Record<number, number> = {};
  for (const [c, at] of Object.entries(state.climbers)) atStakeSteps[Number(c)] = at - (state.base[Number(c)] ?? 0);
  const atStake = progressFraction(state, state.climbers);
  let gain = 0;
  for (const r of ALL_ROLLS) {
    let best = -Infinity;
    for (const o of legalOptions(r, state)) {
      const after = applyMove(state, o.columns);
      if (after) best = Math.max(best, progressFraction(state, after) - atStake);
    }
    if (best > -Infinity) gain += best;
  }
  const ev = gain / ROLLS - bust.probability * atStake;
  const r28 = ruleOf28(state);
  let recommendation: 'continue' | 'stop';
  let reason: string;
  if (wins) {
    recommendation = 'stop';
    reason = 'Stopping now saves your climbers and wins the game.';
  } else if (Object.keys(state.climbers).length === 0) {
    recommendation = 'continue';
    reason = 'Nothing is at stake yet.';
  } else {
    recommendation = ev > 0 ? 'continue' : 'stop';
    reason =
      `One more roll busts ${(bust.probability * 100).toFixed(1)}% of the time; it is worth ` +
      `${ev >= 0 ? '+' : ''}${ev.toFixed(3)} of a column on average against ${atStake.toFixed(3)} at stake.`;
  }
  return {
    recommendation,
    reason,
    wins_game_if_you_stop: wins,
    bust,
    at_stake_steps: atStakeSteps,
    at_stake: round4(atStake),
    expected_value_of_one_more_roll: round4(ev),
    rule_of_28: r28,
    signals_agree: wins || r28.says === recommendation,
  };
}

// ---------------------------------------------------------------------------
// The advisor

export interface CantStopAdvice {
  state?: string;
  your_turn: boolean;
  active_player?: string;
  note?: string;
  board: Omit<Board, 'turn' | 'opponentSteps'> & { climbers: Record<number, number>; climbers_free: number };
  bust_next_roll?: BustOdds;
  dice?: number[];
  dice_choices?: RankedOption[];
  continue_or_stop?: ContinueAdvice;
  bust?: boolean;
  next_tool?: string;
}

const isDie = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 6;

/** Advice for the position in `gd`; `opts.dice` ranks a what-if roll instead of the one on the table. */
export function adviseCantStop(gd: Rec, me: string | undefined, opts: { dice?: number[] } = {}): CantStopAdvice {
  const board = normalizeBoard(gd, me);
  const state = stateName(gd);
  const args = asRec(asRec(gd.gamestate).args);
  const yourTurn = me !== undefined && board.active_player === me;
  const { turn, opponentSteps, ...shown } = board;
  const out: CantStopAdvice = {
    ...(state !== undefined ? { state } : {}),
    your_turn: yourTurn,
    ...(board.active_player !== undefined ? { active_player: board.active_player } : {}),
    board: { ...shown, climbers: turn.climbers, climbers_free: MAX_CLIMBERS - Object.keys(turn.climbers).length },
  };
  if (!yourTurn) {
    out.note = 'It is not your turn: the analysis is for the active player\'s position.';
  }

  const tableDice = Array.isArray(args.dice) ? args.dice.map((d) => int(d)) : [];
  if (opts.dice) {
    out.dice = [...opts.dice];
    out.dice_choices = rankOptions(legalOptions(opts.dice, turn), turn, opponentSteps);
    if (out.dice_choices.length === 0) out.bust = true;
    return out;
  }

  if (state === 'diceChoice') {
    if (tableDice.every(isDie)) out.dice = tableDice as number[];
    out.dice_choices = rankOptions(optionsFromPossibleMoves(args.possibleMoves), turn, opponentSteps);
    if (yourTurn) {
      const best = out.dice_choices[0];
      out.next_tool = best
        ? `bga_cantstop_choose_dice {combo_id: ${best.combo_id}, combo_side: ${best.combo_side}} for the top choice`
        : 'bga_cantstop_choose_dice';
    }
    return out;
  }
  if (state === 'failConfirm') {
    out.bust = true;
    if (tableDice.length && tableDice.every(isDie)) out.dice = tableDice as number[];
    if (yourTurn) out.next_tool = 'bga_cantstop_confirm_bust — no choice can move a climber; this turn\'s progress is lost.';
    return out;
  }
  out.bust_next_roll = bustProbability(turn);
  if (state === 'continueChoice') {
    out.continue_or_stop = continueAdvice(turn);
    if (yourTurn) out.next_tool = `bga_cantstop_continue {choice: "${out.continue_or_stop.recommendation}"}`;
  }
  return out;
}
