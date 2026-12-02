import { afterEach, describe, expect, it } from 'vitest';
import { parseToolResult } from '@chrischall/mcp-utils/test';
import { USER_ID, harnessFor, ok } from './helpers.js';
import { TABLE_ID, frameworkGamedatas, tableRecord } from './fixtures.js';

// bga_play_recommended: the generic autoplay, dispatching to the game plugin's advisor.
// Synthetic tables only.

const TABLE_PATH = '/table/table/tableinfos.html';
const card = (id: number, n: number, location: string, arg: number | string) => ({ id: String(id), type_arg: String(n), location, location_arg: String(arg) });
const gd6 = {
  ...frameworkGamedatas({ stateId: 3, stateName: 'cardSelect', type: 'multipleactiveplayer', possibleactions: ['actCardSelect'] }),
  gamestate: { id: 3, active_player: USER_ID, multiactive: [USER_ID], args: {} },
  table: { 1: [card(16, 12, 'table', 10)], 2: [card(25, 23, 'table', 20)], 3: [card(62, 69, 'table', 30)], 4: [card(73, 78, 'table', 40), card(74, 80, 'table', 41), card(75, 81, 'table', 42), card(77, 82, 'table', 43), card(76, 90, 'table', 44)] },
  hand: { 18: card(18, 37, 'hand', USER_ID), 50: card(50, 99, 'hand', USER_ID) },
};

let h: Awaited<ReturnType<typeof harnessFor>> | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const at = async (game: string, gd: unknown, over: Record<string, unknown> = {}) => {
  h = await harnessFor({
    [TABLE_PATH]: ok(tableRecord({ game_name: game, game_id: '1', ...over })),
    [`/1/${game}/${game}/gamedatas.html`]: ok({ data: gd }),
    [`/1/${game}/${game}/actCardSelect.html`]: ok(null),
  });
  return h.harness.callTool('bga_play_recommended', { table_id: TABLE_ID });
};

describe('bga_play_recommended', () => {
  it('plays the game advisor\'s move through the shared gate (6 nimmt!)', async () => {
    const res = await at('sechsnimmt', gd6);
    const first = parseToolResult<{ confirmToken: string; preview: Record<string, unknown> }>(res);
    expect(first.preview.move).toMatch(/37/);
    expect(first.preview.why).toBeTruthy();
    expect(first.preview.caveat).toBeUndefined();
    await h!.harness.callTool('bga_play_recommended', { table_id: TABLE_ID, confirmToken: first.confirmToken });
    const sent = h!.transport.apiCalls.find((c) => c.path.includes('/actCardSelect.html'))!;
    expect(new URLSearchParams(sent.path.split('?')[1]).get('card_id')).toBe('18');
  });

  it('a game without an advisor is refused, naming the games that have one and the generic route', async () => {
    const res = await at('racer', frameworkGamedatas({ stateName: 'planification', possibleactions: ['actPlan'] }));
    expect(res.isError).toBe(true);
    const text = JSON.stringify(res);
    expect(text).toMatch(/cantstop/);
    expect(text).toMatch(/bga_game_actions/);
  });

  it('refuses a ranked table outright', async () => {
    const res = await at('sechsnimmt', gd6, { unranked: '0', options: { '201': '0' } });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toMatch(/ranked/i);
  });
});

describe('bga_play_recommended at Heat', () => {
  it('plans against the corner ahead: right before a limit-2 corner with no Heat, no more than 2 speed', async () => {
    const range = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => a + i);
    const gdH = {
      ...frameworkGamedatas({ stateId: 2, stateName: 'planification', type: 'multipleactiveplayer', possibleactions: ['actPlan'] }),
      gamestate: {
        id: 2,
        active_player: USER_ID,
        multiactive: [USER_ID],
        args: { _private: { gear: '2', cards: [1, 2, 3, 4], speeds: { 1: 1, 2: 1, 3: 4, 4: 4 }, cells: range(9, 38) } },
      },
      circuitDatas: { corners: { '10': { speed: 2, sector: range(10, 40) }, '40': { speed: 5, sector: range(0, 10) } } },
      constructors: { '0': { id: 0, pId: Number(USER_ID), carCell: 9, gear: 2, engine: {} } },
    };
    h = await harnessFor({
      [TABLE_PATH]: ok(tableRecord({ game_name: 'heat', game_id: '1' })),
      '/1/heat/heat/gamedatas.html': ok({ data: gdH }),
      '/1/heat/heat/actPlan.html': ok(null),
    });
    const first = parseToolResult<{ confirmToken: string; preview: Record<string, unknown> }>(
      await h.harness.callTool('bga_play_recommended', { table_id: TABLE_ID }),
    );
    expect(first.preview.game_action).toBe('actPlan');
    expect(first.preview.caveat).toBeUndefined();
    expect(JSON.parse(String((first.preview.args as Record<string, unknown>).cardIds)).sort()).toEqual([1, 2]);
  });
});
