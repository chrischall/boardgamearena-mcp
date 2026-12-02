// Each game's advisor as one function: the move to play for the pending decision,
// from the position as the seat to act sees it. Moved out of the per-game tools so
// the generic bga_play_recommended and the typed *_play_recommended tools share it
// (src/tools/play.ts sends the result through the same gate as every move).

import { McpToolError } from '@chrischall/mcp-utils';
import type { QueryValue } from '../client.js';
import { stateName } from '../tables.js';
import { adviseCantStop, bustProbability, normalizeBoard } from './cantstop.js';
import { advisePickomino, type StopChoice } from './pickomino.js';
import { pickominoPosition } from './pickomino-state.js';
import { adviseSechsnimmt, cheapestRow, sechsnimmtPosition } from './sechsnimmt.js';
import { adviseHeatPlan, chooseReact, chooseSlipstream, chooseSpeed, heatPosition } from './heat.js';

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});

export interface PlayContext {
  gd: Rec;
  /** The seat the move is for: the user, or the hot-seat seat to act. */
  actor: string;
  tableId: string;
}

export interface Recommendation {
  action: string;
  args: Record<string, QueryValue>;
  /** The move in words, e.g. "Play card 37". */
  label: string;
  why: string;
  /** More for the preview (dice, rows, odds). */
  preview?: Rec;
}

const nothingToPlay = (c: PlayContext, label: string) =>
  new McpToolError(`Table ${c.tableId} is in state ${stateName(c.gd) ?? 'unknown'}: there is no ${label} decision to play.`, {
    hint: 'bga_wait_for_turn waits until there is.',
  });

export function recommendCantStop(c: PlayContext): Recommendation {
  const state = stateName(c.gd) ?? 'unknown';
  const advice = adviseCantStop(c.gd, c.actor);
  const gsArgs = rec(rec(c.gd.gamestate).args);
  const dice = Array.isArray(gsArgs.dice) ? { dice: gsArgs.dice } : {};
  if (state === 'diceChoice') {
    const top = advice.dice_choices?.[0];
    if (!top) throw new McpToolError(`Table ${c.tableId} offers no dice choice to play.`, {});
    return {
      action: 'actDiceChoice',
      args: { combo_id: top.combo_id, combo_side: top.combo_side },
      label: top.label,
      why: `Ranked first of ${advice.dice_choices!.length}: progress ${top.progress}, bust chance after ${(top.bust_after * 100).toFixed(1)}%.`,
      preview: dice,
    };
  }
  if (state === 'continueChoice') {
    const r = advice.continue_or_stop!;
    const go = r.recommendation === 'continue';
    const bust = bustProbability(normalizeBoard(c.gd, c.actor).turn);
    return {
      action: 'actContinueChoice',
      args: { continue: go },
      label: go ? 'Roll again (continue)' : 'Stop and save this turn\'s progress',
      why: r.reason,
      preview: { bust_chance_next_roll: `${(bust.probability * 100).toFixed(1)}%`, rule_of_28_agrees: r.signals_agree },
    };
  }
  if (state === 'failConfirm') {
    return { action: 'actFailConfirm', args: {}, label: 'Confirm the bust: no pairing moves a climber', why: 'No pairing can move a climber.', preview: dice };
  }
  throw nothingToPlay(c, "Can't Stop");
}

export function recommendPickomino(c: PlayContext): Recommendation {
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
  throw nothingToPlay(c, 'Pickomino');
}

export function recommendSechsnimmt(c: PlayContext): Recommendation {
  const pos = sechsnimmtPosition(c.gd);
  const state = stateName(c.gd) ?? 'unknown';
  if (state === 'cardSelect') {
    if (pos.hand.length === 0) {
      throw new McpToolError(`Table ${c.tableId} shows no hand to play from.`, { hint: 'Read the table with bga_get_game_state.' });
    }
    const a = adviseSechsnimmt({ hand: pos.hand.map((h) => h.card), rows: pos.rows, players: Math.max(2, pos.players) });
    const id = pos.hand.find((h) => h.card === a.best.card)!.id;
    return {
      action: 'actCardSelect',
      args: { card_id: id },
      label: `Play card ${a.best.card}`,
      why: a.recommendation,
      preview: { rows: pos.rows, ...(pos.professional ? { note: 'Professional variant: the advice assumes standard rules.' } : {}) },
    };
  }
  if (state === 'takeRow') {
    const r = cheapestRow(pos.rows);
    return { action: 'actTakeRow', args: { row_id: r.row }, label: `Take row ${r.row}`, why: `Row ${r.row} has the fewest bullheads (${r.heads}).`, preview: { rows: pos.rows } };
  }
  if (state === 'rowSelect') {
    throw new McpToolError(
      `Table ${c.tableId} plays the professional variant and asks which end of a row to place on: the advisor does not model it.`,
      { hint: 'Choose with bga_sechsnimmt_take_row.' },
    );
  }
  throw nothingToPlay(c, '6 nimmt!');
}

export function recommendHeat(c: PlayContext): Recommendation {
  const state = stateName(c.gd) ?? 'unknown';
  const args = rec(rec(c.gd.gamestate).args);
  const pos = heatPosition(c.gd, c.actor);
  switch (state) {
    case 'planification': {
      const a = adviseHeatPlan(pos);
      return {
        action: 'actPlan',
        args: { cardIds: JSON.stringify(a.best.card_ids) },
        label: `Plan gear ${a.best.gear}: cards ${a.best.card_ids.join(', ')}`,
        why: a.recommendation,
        preview: { plan: a.best, alternatives: a.alternatives, heat_left: pos.heat },
      };
    }
    case 'chooseSpeed': {
      const s = chooseSpeed(args);
      return { action: 'actChooseSpeed', args: { speed: s.speed, choice: JSON.stringify(s.choice) }, label: `Move ${s.speed}`, why: 'Of the moves offered, the one costing the least Heat, then the furthest.' };
    }
    case 'react': {
      const r = chooseReact(args, pos.heat);
      if ('cry' in r) return { action: 'actCryCauseNotEnoughHeatToPay', args: {}, label: 'Declare you cannot pay the Heat', why: 'A mandatory Heat payment cannot be made.' };
      if ('pass' in r) return { action: 'actPassReact', args: {}, label: 'Done reacting', why: 'No symbol left that helps without costing Heat.' };
      return {
        action: 'actReact',
        args: { symbol: r.symbol, entries: JSON.stringify(r.entries), n: r.n },
        label: `React: ${r.symbol}${r.n > 1 ? ` ${r.n}` : ''}`,
        why: 'Mandatory symbols, Cooldown and Reduce Stress always; a speed symbol only when it costs no extra Heat.',
      };
    }
    case 'slipstream': {
      const s = chooseSlipstream(args);
      return { action: 'actSlipstream', args: { speed: s }, label: s ? `Slipstream ${s}` : 'No slipstream', why: s ? 'It adds no Heat.' : 'Slipstreaming would cost Heat over a corner line (or is not offered).' };
    }
    case 'checkCorner':
      return { action: 'actCheckCorner', args: {}, label: 'Check the corner', why: 'The game resolves the corner line just crossed.' };
    case 'discard':
      return { action: 'actDiscard', args: { cardIds: '[]' }, label: 'Keep the hand', why: 'Nothing to discard (Stress and Heat cannot be discarded).' };
    case 'confirmEndOfRace':
    case 'confirmResults':
      return { action: 'actConfirmResults', args: {}, label: 'Confirm the results', why: 'The race is over.' };
  }
  throw nothingToPlay(c, 'Heat');
}
