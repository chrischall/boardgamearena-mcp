import { afterEach, describe, expect, it } from 'vitest';
import { parseToolResult } from '@chrischall/mcp-utils/test';
import { USER_ID, harnessFor, ok } from './helpers.js';
import { OPPONENT_ID, TABLE_ID, frameworkGamedatas, tableRecord } from './fixtures.js';

// bga_get_game_state at a hot-seat table: the state as the seat that is to act.
// Synthetic tables only — nothing reaches Board Game Arena.

const HS = '1000009';
const TABLE_PATH = '/table/table/tableinfos.html';
const GD = '/1/racer/racer/gamedatas.html';
const GD_AS = (seat: string) => `${GD}?table=${TABLE_ID}&testuser=${seat}`;

const rec = (hotseat = true) =>
  tableRecord({
    game_name: 'racer',
    game_id: '9999',
    players: {
      [USER_ID]: { fullname: 'PlayerOne', table_order: '1' },
      [hotseat ? HS : OPPONENT_ID]: { fullname: hotseat ? '_hotseat01' : 'PlayerTwo', table_order: '2' },
    },
  });

const gdWith = (multiactive: string[], secret: string) => {
  const base = frameworkGamedatas({ stateId: 12, stateName: 'planification', type: 'multipleactiveplayer', possibleactions: ['actPlan'], active: USER_ID });
  const states = base.gamestates as Record<string, Record<string, unknown>>;
  return {
    ...base,
    gamestates: { 12: { ...states['12'], descriptionmyturn: '${you} must select the gear and card(s) to play' } },
    gamestate: { ...(base.gamestate as object), multiactive, args: { _private: { secret } } },
  };
};

let h: Awaited<ReturnType<typeof harnessFor>> | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

interface State {
  state: { args: { _private: { secret: string } }; still_to_act?: string[]; prompt?: string };
  your_turn: boolean | null;
  viewing_as?: { player_id: string; hotseat: boolean };
}

const read = async (gd: unknown, hsGd?: unknown, r = rec()) => {
  h = await harnessFor({ [TABLE_PATH]: ok(r), [GD]: ok({ data: gd }), ...(hsGd ? { [GD_AS(HS)]: ok({ data: hsGd }) } : {}) });
  return parseToolResult<State>(await h.harness.callTool('bga_get_game_state', { table_id: TABLE_ID }));
};

describe('bga_get_game_state where several act at once', () => {
  it('lists who is still to act, and it is your turn while you are among them', async () => {
    const s = await read(gdWith([USER_ID, HS], 'mine'));
    expect(s.state.still_to_act).toEqual([USER_ID, HS]);
    expect(s.your_turn).toBe(true);
    expect(s.state.args._private.secret).toBe('mine');
    expect(s.viewing_as).toBeUndefined();
  });

  it('once you have acted, it reads the table as the hot seat still to act (its private args)', async () => {
    const s = await read(gdWith([HS], 'mine'), gdWith([HS], 'theirs'));
    expect(s.viewing_as).toEqual({ player_id: HS, hotseat: true });
    expect(s.your_turn).toBe(true);
    expect(s.state.args._private.secret).toBe('theirs');
  });

  it('waiting on a real opponent only: not your turn', async () => {
    const s = await read(gdWith([OPPONENT_ID], 'mine'), undefined, rec(false));
    expect(s.your_turn).toBe(false);
  });

  it('the prompt for the player to act is given as text', async () => {
    const s = await read(gdWith([USER_ID], 'mine'));
    expect(s.state.prompt).toBe('You must select the gear and card(s) to play');
  });
});

describe('bga_get_game_state at a game this MCP knows', () => {
  it('adds the decoded position, the game\'s notes and its typed tools (6 nimmt!)', async () => {
    const gd6 = {
      ...frameworkGamedatas({ stateId: 3, stateName: 'cardSelect', type: 'multipleactiveplayer', possibleactions: ['actCardSelect'] }),
      table: { 1: [{ id: '5', type_arg: '12', location_arg: '1' }], 2: [], 3: [], 4: [] },
      hand: { 9: { id: '9', type_arg: '37' } },
    };
    h = await harnessFor({
      [TABLE_PATH]: ok(tableRecord({ game_name: 'sechsnimmt', game_id: '1008' })),
      '/1/sechsnimmt/sechsnimmt/gamedatas.html': ok({ data: gd6 }),
    });
    const s = parseToolResult<{ game_view: { position: { rows: number[][]; hand: unknown[] }; notes: string[]; typed_tools: string[] } }>(
      await h.harness.callTool('bga_get_game_state', { table_id: TABLE_ID }),
    );
    expect(s.game_view.position.rows[0]).toEqual([12]);
    expect(s.game_view.position.hand).toEqual([{ card: 37, id: '9' }]);
    expect(s.game_view.notes.length).toBeGreaterThan(0);
    expect(s.game_view.typed_tools).toContain('bga_sechsnimmt_play_card');
  });

  it('a game with no module has no game_view', async () => {
    const s = await read(gdWith([USER_ID], 'mine'));
    expect((s as unknown as Record<string, unknown>).game_view).toBeUndefined();
  });
});
