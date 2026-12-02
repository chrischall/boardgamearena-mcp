// Heat: Pedal to the Metal: the corner-aware advisor (src/games/heat.ts) and
// the live-verified actions. No typed tools: its moves go through
// bga_perform_action and bga_play_recommended.

import { McpToolError, asRec, definePlugin, stateName, type PlayContext, type Recommendation } from '../plugin-sdk.js';
import { adviseHeatPlan, chooseReact, chooseSlipstream, chooseSpeed, heatPosition } from '../games/heat.js';

function recommend(c: PlayContext): Recommendation {
  const state = stateName(c.gd) ?? 'unknown';
  const args = asRec(asRec(c.gd.gamestate).args);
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
  throw new McpToolError(`Table ${c.tableId} is in state ${state}: there is no Heat decision to play.`, {
    hint: 'bga_wait_for_turn waits until there is.',
  });
}

const TOOL = 'bga_perform_action';

export default definePlugin({
  apiVersion: 1,
  game: 'heat',
  label: 'Heat: Pedal to the Metal',
  actions: [
    { name: 'actPlan', args: { cardIds: 'JSON list of the card ids to play; how many = your new gear (±1 free, ±2 costs 1 Heat)' }, verified: true, tool: TOOL, states: ['planification'] },
    { name: 'actChooseSpeed', args: { speed: 'a key of args.speeds', choice: 'JSON of that speed\'s choices[0]' }, verified: true, tool: TOOL, states: ['chooseSpeed'] },
    { name: 'actReact', args: { symbol: 'a key of args.symbols', entries: 'JSON list of that symbol\'s entry keys', n: 'how many (the symbol\'s max)' }, verified: true, tool: TOOL, states: ['react'] },
    { name: 'actPassReact', args: {}, verified: true, tool: TOOL, states: ['react'] },
    { name: 'actCryCauseNotEnoughHeatToPay', args: {}, verified: false, tool: TOOL, states: ['react'] },
    { name: 'actSlipstream', args: { speed: 'a key of args.speeds, or 0 to decline' }, verified: true, tool: TOOL, states: ['slipstream'] },
    { name: 'actCheckCorner', args: {}, verified: true, tool: TOOL, states: ['checkCorner'] },
    { name: 'actDiscard', args: { cardIds: 'JSON list of card ids to discard ([] keeps the hand)' }, verified: true, tool: TOOL, states: ['discard'] },
    { name: 'actConfirmResults', args: {}, verified: false, tool: TOOL },
  ],
  notes: [
    'CORNERS DECIDE THE RACE: crossing a corner line at a Speed over its limit costs Heat = the difference; if the engine cannot pay, the car SPINS OUT (back before the corner, gear 1, +1 Stress, +2 in gear 3-4). Plan the speed against the next corner, not the most cards.',
    'circuitDatas.corners is {<position>: {speed: limit, sector: [cells up to the next corner]}}; args._private.cells[s] is the cell speed s lands on, so entering another corner\'s sector = crossing its line.',
    'Stress cards (speeds [1,2,3,4]) flip a random basic card: their speed is a gamble, worst near a tight corner. Heat in the engine is the constructor\'s engine; it returns only by Cooldown.',
    'bga_play_recommended plays the corner-aware advisor; game_view.plan ranks every gear and hand.',
  ],
  position: (gd, actor) => {
    if (!actor) return undefined;
    const p = heatPosition(gd, actor);
    const cards = asRec(asRec(asRec(gd.gamestate).args)._private).cards;
    const base = { gear: p.gear, heat_in_engine: p.heat };
    // Only while planning with a hand: an empty list is truthy, and a hand no gear can play has no plan.
    if (!Array.isArray(cards) || cards.length === 0) return base;
    try {
      return { ...base, plan: adviseHeatPlan(p) };
    } catch (e) {
      return { ...base, plan_error: (e as Error).message };
    }
  },
  recommend,
});
