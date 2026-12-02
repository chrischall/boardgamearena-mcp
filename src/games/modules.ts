// What this MCP knows about each game, in one place, for every tool to share.
//
// The generic layer (bga_get_game_state, bga_game_actions, bga_perform_action,
// bga_play_recommended) works for any BGA game from the game's own state and
// client code. A game module adds what was learned by playing it: each action's
// arguments and meaning (and whether a whole live game verified it), facts about
// the game's data, a reader that decodes the position, and an advisor. The
// typed per-game tools are thin wrappers over the same modules and the same
// send path as bga_perform_action.

import { phpAssoc, type QueryValue } from '../client.js';
import { normalizeBoard } from './cantstop.js';
import { latestOp, pickominoPosition } from './pickomino-state.js';
import { sechsnimmtPosition } from './sechsnimmt.js';
import { heatPosition, adviseHeatPlan } from './heat.js';
import { recommendCantStop, recommendHeat, recommendPickomino, recommendSechsnimmt, type PlayContext, type Recommendation } from './recommend.js';

type Rec = Record<string, unknown>;

export interface ActionSpec {
  /** The action as the game's client sends it. */
  name: string;
  /** Argument name → what to send (empty when the action takes none). */
  args: Record<string, string>;
  /** A whole live game saw it work (2026-12-01). Unverified actions keep MOVE_CAVEAT in their preview. */
  verified: boolean;
  /** The typed tool that sends it. */
  tool: string;
  /** The state(s) it is played in. */
  states?: string[];
}

export interface GameModule {
  game: string;
  label: string;
  actions: ActionSpec[];
  /** Facts about the game's data a player of it needs (field meanings, ids versus numbers). */
  notes: string[];
  /** The position decoded from gamedatas, for the seat it was read as (`actor`). */
  position?: (gd: Rec, actor: string | undefined) => unknown;
  /** The advisor: the move for the pending decision, as the seat to act (throws when there is none). */
  recommend?: (c: PlayContext) => Recommendation;
  /** Arguments the game needs that the tool can fill in from the table (given ones win). */
  fillArgs?: (gd: Rec, action: string, args: Record<string, QueryValue>) => Record<string, QueryValue>;
}

const CANTSTOP: GameModule = {
  game: 'cantstop',
  label: "Can't Stop",
  actions: [
    {
      name: 'actDiceChoice',
      args: {
        combo_id: 'the pairing, 0-2: index into args.possibleMoves',
        combo_side: '0 or 1, which sum of the pairing; 0 for a pairing that moves both columns',
      },
      verified: true,
      tool: 'bga_cantstop_choose_dice',
      states: ['diceChoice'],
    },
    {
      name: 'actContinueChoice',
      args: { continue: 'true to roll again, false to stop and save' },
      verified: true,
      tool: 'bga_cantstop_continue',
      states: ['continueChoice'],
    },
    { name: 'actFailConfirm', args: {}, verified: false, tool: 'bga_cantstop_confirm_bust', states: ['failConfirm'] },
  ],
  notes: [
    'Column heights count DOWN: steps climbed = column length − height; height 0 means the column is won.',
    'bga_cantstop_advise ranks the choices (exact bust odds); bga_play_recommended plays its pick.',
  ],
  position: (gd, actor) => normalizeBoard(gd, actor),
  recommend: recommendCantStop,
};

const PICKOMINO: GameModule = {
  game: 'pickomino',
  label: 'Pickomino',
  actions: [
    { name: 'RollDice', args: { lastop: 'the highest op_id in gamedatas op (filled in)' }, verified: true, tool: 'bga_pickomino_roll' },
    {
      name: 'getadie',
      args: { die: 'the face to keep, 1-6 (6 = worm); every die of that face is kept', lastop: 'filled in' },
      verified: true,
      tool: 'bga_pickomino_take_die',
    },
    {
      name: 'getatile',
      args: {
        from: 'a grill tile (21-36), or for a steal the owner\'s position counted on from yours (1 = next seat)',
        pid: '0 for a grill tile; for a steal, the owner\'s player id',
        lastop: 'filled in',
      },
      verified: true,
      tool: 'bga_pickomino_take_tile',
    },
    { name: 'failedAttempt', args: { lastop: 'filled in' }, verified: false, tool: 'bga_pickomino_play_recommended' },
  ],
  notes: [
    'There is no board in gamedatas, only an operation log (op) the client replays; the position is rebuilt from it.',
    'A bust ends the turn on the server (state FAILED): failedAttempt was never needed in a live game.',
  ],
  position: (gd) => pickominoPosition(gd),
  recommend: recommendPickomino,
  fillArgs: (gd, _action, args) => {
    if (args.lastop !== undefined) return args;
    const op = latestOp(gd);
    return op === undefined ? args : { ...args, lastop: op };
  },
};

const DOWNFORCE: GameModule = {
  game: 'downforce',
  label: 'Downforce',
  actions: [
    { name: 'placeAuction', args: { card: 'the speed card\'s type_arg (the key of speed_cards), not its card id' }, verified: true, tool: 'bga_downforce_bid' },
    { name: 'passAuction', args: {}, verified: true, tool: 'bga_downforce_bid' },
    { name: 'placeSpeedCard', args: { card_id: 'the speed card\'s type_arg (the key of speed_cards), not its card id' }, verified: true, tool: 'bga_downforce_play_speed_card' },
    {
      name: 'moveCar',
      args: { color: 'the car\'s colour', destination: 'the space to move to', use_best: 'optional' },
      verified: true,
      tool: 'bga_downforce_move_car',
    },
    { name: 'declineMovement', args: {}, verified: false, tool: 'bga_downforce_decline_move' },
    { name: 'keepPower', args: { power: 'the power to keep' }, verified: false, tool: 'bga_downforce_choose' },
    { name: 'jokerColorchosen', args: { color: 'a colour' }, verified: true, tool: 'bga_downforce_choose' },
    { name: 'betColorchosen', args: { color: 'a colour' }, verified: true, tool: 'bga_downforce_choose' },
    { name: 'colorToRemoveChosen', args: { color: 'a colour' }, verified: false, tool: 'bga_downforce_choose' },
    { name: 'movementOrderChosen', args: { order: 'e.g. inverse' }, verified: false, tool: 'bga_downforce_choose' },
  ],
  notes: [
    'Speed cards are named by type_arg, not card id: hand is {<card id>: {id, type_arg}}, speed_cards is keyed by type_arg ([[spaces, colour], …]). The card id is refused ("not in your hand").',
  ],
  // The viewer's speed cards by the name the actions take (type_arg), with what each moves.
  position: (gd) => {
    const cards = phpAssoc(gd.speed_cards);
    return {
      hand: Object.values(phpAssoc(gd.hand)).map((c) => {
        const type = String((c as Rec).type_arg);
        return { type_arg: type, card_id: String((c as Rec).id), moves: cards[type] };
      }),
    };
  },
};

const SECHSNIMMT: GameModule = {
  game: 'sechsnimmt',
  label: '6 nimmt!',
  actions: [
    {
      name: 'actCardSelect',
      args: { card_id: 'the card\'s id (the key in hand), not its number (type_arg)' },
      verified: true,
      tool: 'bga_sechsnimmt_play_card',
      states: ['cardSelect'],
    },
    { name: 'actTakeRow', args: { row_id: 'the row, 1-4' }, verified: true, tool: 'bga_sechsnimmt_take_row', states: ['takeRow'] },
    { name: 'actRowSelect', args: { row_id: 'the row, 1-4' }, verified: false, tool: 'bga_sechsnimmt_take_row', states: ['rowSelect'] },
  ],
  notes: [
    'table holds the four rows ({<row 1-4>: [card]}, ordered by location_arg); hand is the viewer\'s cards ({<card id>: {id, type_arg = number}}).',
    'Hands are private: a hot-seat seat\'s hand is only in the table read as that seat.',
    'professional > 1 is the variant where a card may go on either end of a row (not modelled by the advisor).',
  ],
  position: (gd) => sechsnimmtPosition(gd),
  recommend: recommendSechsnimmt,
};

const HEAT_VERIFIED = 'bga_perform_action';
const HEAT: GameModule = {
  game: 'heat',
  label: 'Heat: Pedal to the Metal',
  actions: [
    { name: 'actPlan', args: { cardIds: 'JSON list of the card ids to play; how many = your new gear (±1 free, ±2 costs 1 Heat)' }, verified: true, tool: HEAT_VERIFIED, states: ['planification'] },
    { name: 'actChooseSpeed', args: { speed: 'a key of args.speeds', choice: 'JSON of that speed\'s choices[0]' }, verified: true, tool: HEAT_VERIFIED, states: ['chooseSpeed'] },
    { name: 'actReact', args: { symbol: 'a key of args.symbols', entries: 'JSON list of that symbol\'s entry keys', n: 'how many (the symbol\'s max)' }, verified: true, tool: HEAT_VERIFIED, states: ['react'] },
    { name: 'actPassReact', args: {}, verified: true, tool: HEAT_VERIFIED, states: ['react'] },
    { name: 'actCryCauseNotEnoughHeatToPay', args: {}, verified: false, tool: HEAT_VERIFIED, states: ['react'] },
    { name: 'actSlipstream', args: { speed: 'a key of args.speeds, or 0 to decline' }, verified: true, tool: HEAT_VERIFIED, states: ['slipstream'] },
    { name: 'actCheckCorner', args: {}, verified: true, tool: HEAT_VERIFIED, states: ['checkCorner'] },
    { name: 'actDiscard', args: { cardIds: 'JSON list of card ids to discard ([] keeps the hand)' }, verified: true, tool: HEAT_VERIFIED, states: ['discard'] },
    { name: 'actConfirmResults', args: {}, verified: false, tool: HEAT_VERIFIED },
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
    const priv = (gd.gamestate as Rec | undefined)?.args as Rec | undefined;
    const cards = priv && (priv._private as Rec | undefined)?.cards;
    const base = { gear: p.gear, heat_in_engine: p.heat };
    // Only while planning with a hand: an empty list is truthy, and a hand no gear can play has no plan.
    if (!Array.isArray(cards) || cards.length === 0) return base;
    try {
      return { ...base, plan: adviseHeatPlan(p) };
    } catch (e) {
      return { ...base, plan_error: (e as Error).message };
    }
  },
  recommend: recommendHeat,
};

export const GAME_MODULES: Record<string, GameModule> = {
  heat: HEAT,
  cantstop: CANTSTOP,
  pickomino: PICKOMINO,
  downforce: DOWNFORCE,
  sechsnimmt: SECHSNIMMT,
};

export const gameModule = (game: string): GameModule | undefined => GAME_MODULES[game];

/** The typed tools of a game, in the order its actions are listed. */
export const typedTools = (m: GameModule): string[] => [...new Set(m.actions.map((a) => a.tool))];

export const actionSpec = (game: string, action: string): ActionSpec | undefined =>
  GAME_MODULES[game]?.actions.find((a) => a.name === action);
