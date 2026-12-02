import { describe, expect, it } from 'vitest';
import { actionSpec, gameModule, plugins } from '../src/plugin-host/registry.js';

const GAME_MODULES = Object.fromEntries(plugins().map((p) => [p.game, p]));

// The game plugins (src/plugins/*.ts) are what the typed tools and the generic tools share: each game's
// actions (with which were seen to work live), its notes, its position reader and its advisor.

describe('built-in game plugins', () => {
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

describe('heat position', () => {
  // A hand no legal gear can play (gear 4, no Heat to shift two, one card): the advisor has no plan.
  const stuck = {
    circuitDatas: { corners: {} },
    constructors: { '0': { pId: 7, gear: 4, engine: {} } },
    gamestate: { args: { _private: { gear: '4', cards: [1], speeds: { 1: 2 }, cells: [0, 1, 2] } } },
  };

  it('reports the car without a plan when the advisor has none, instead of failing the state read', () => {
    const pos = GAME_MODULES.heat!.position!(stuck, '7') as Record<string, unknown>;
    expect(pos).toMatchObject({ gear: 4, heat_in_engine: 0 });
    expect(pos.plan).toBeUndefined();
    expect(String(pos.plan_error)).toMatch(/No legal plan/);
  });

  it('adds no plan for an empty hand', () => {
    const empty = { ...stuck, gamestate: { args: { _private: { gear: '4', cards: [], speeds: {}, cells: [0] } } } };
    const pos = GAME_MODULES.heat!.position!(empty, '7') as Record<string, unknown>;
    expect(pos.plan).toBeUndefined();
    expect(pos.plan_error).toBeUndefined();
  });
});
