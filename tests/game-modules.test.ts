import { describe, expect, it } from 'vitest';
import { GAME_MODULES, actionSpec, gameModule } from '../src/games/modules.js';

// The game modules are what the typed tools and the generic tools share: each game's actions
// (with which were seen to work live), its notes, its position reader and its advisor.

describe('game modules', () => {
  it('covers the games this MCP has played', () => {
    expect(Object.keys(GAME_MODULES).sort()).toEqual(['cantstop', 'downforce', 'heat', 'pickomino', 'sechsnimmt']);
    expect(gameModule('racer')).toBeUndefined();
  });

  it('marks verified exactly the actions a whole live game verified (CLAUDE.md)', () => {
    const verified = Object.values(GAME_MODULES)
      .flatMap((m) => m.actions.filter((a) => a.verified).map((a) => `${m.game}.${a.name}`))
      .sort();
    expect(verified).toEqual(
      [
        'cantstop.actContinueChoice',
        'cantstop.actDiceChoice',
        'downforce.betColorchosen',
        'downforce.jokerColorchosen',
        'downforce.moveCar',
        'downforce.passAuction',
        'downforce.placeAuction',
        'downforce.placeSpeedCard',
        'heat.actChooseSpeed',
        'heat.actCheckCorner',
        'heat.actDiscard',
        'heat.actPassReact',
        'heat.actPlan',
        'heat.actReact',
        'heat.actSlipstream',
        'pickomino.RollDice',
        'pickomino.getadie',
        'pickomino.getatile',
        'sechsnimmt.actCardSelect',
        'sechsnimmt.actTakeRow',
      ].sort(),
    );
    expect(actionSpec('cantstop', 'actFailConfirm')!.verified).toBe(false);
    expect(actionSpec('heat', 'actConfirmResults')!.verified).toBe(false);
    expect(actionSpec('racer', 'actPlan')).toBeUndefined();
  });

  it('every action names its arguments and the typed tool that sends it', () => {
    for (const m of Object.values(GAME_MODULES)) {
      for (const a of m.actions) {
        expect(a.args, `${m.game}.${a.name}`).toBeTypeOf('object');
        expect(a.tool, `${m.game}.${a.name}`).toMatch(/^bga_/);
      }
    }
    expect(actionSpec('sechsnimmt', 'actCardSelect')!.args).toHaveProperty('card_id');
    expect(actionSpec('downforce', 'placeSpeedCard')!.args.card_id).toMatch(/type_arg/);
  });

  it('pickomino fills lastop from the operation log', () => {
    const gd = { op: { a: { op_id: '7' }, b: { op_id: '12' } } };
    expect(GAME_MODULES.pickomino!.fillArgs!(gd, 'RollDice', {})).toEqual({ lastop: 12 });
    expect(GAME_MODULES.pickomino!.fillArgs!(gd, 'RollDice', { lastop: 3 })).toEqual({ lastop: 3 });
  });
});
