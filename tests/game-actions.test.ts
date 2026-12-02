import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseToolResult } from '@chrischall/mcp-utils/test';
import { harnessFor, ok } from './helpers.js';
import { TABLE_ID, frameworkGamedatas, tableRecord } from './fixtures.js';

// bga_game_actions: a synthetic game "racer" whose client code is served from a stubbed
// x.boardgamearena.net. Nothing here reaches Board Game Arena.

const TABLE_PATH = '/table/table/tableinfos.html';
const GD = '/1/racer/racer/gamedatas.html';
const PAGE_PATH = '/1/racer';
const BASE = 'https://x.boardgamearena.net/data/themereleases/current/games/racer/261007-1450/';
const page = (modules: boolean) =>
  `<html><script>g_gamethemeurl="${BASE}";</script>${modules ? `<script src="${BASE}/modules/js/Game.js"></script>` : ''}</html>`;

const CODE =
  'plan(){const e=this.hand.getSelection();this.bga.actions.performAction("actPlan",{cardIds:JSON.stringify(e.map(e=>e.id))})}' +
  'react(e,t){this.bga.actions.performAction("actReact",{symbol:e,entries:JSON.stringify(t)})}' +
  'pass(){this.bga.actions.performAction("actPassReact")}' +
  'onReact(s){this.addButton(()=>this.react("cooldown",Object.keys(s.entries)))}' +
  'row(r){const a=this.st==="x"?"actRowA":"actRowB";this.bgaPerformAction(a,{row_id:r})}';

const gd = () => {
  const base = frameworkGamedatas({ stateId: 12, stateName: 'planification', type: 'multipleactiveplayer', possibleactions: ['actPlan', 'actGiveUp'] });
  return {
    ...base,
    gamestates: {
      ...(base.gamestates as object),
      13: { name: 'react', type: 'activeplayer', possibleactions: ['actReact', 'actPassReact'] },
      14: { name: 'rows', type: 'activeplayer', possibleactions: ['actRowA'] },
      15: { name: 'planification', type: 'multipleactiveplayer', possibleactions: ['actPlan'] },
    },
  };
};

const routes = (modules = true) => ({
  [TABLE_PATH]: ok(tableRecord({ game_name: 'racer', game_id: '9999' })),
  [GD]: ok({ data: gd() }),
  [PAGE_PATH]: { status: 200, body: page(modules) },
});

let h: Awaited<ReturnType<typeof harnessFor>> | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

interface Call {
  args: Array<{ name: string; json?: boolean }>;
  snippet: string;
  via?: { method: string; params: string[]; callers: string[] };
}
interface Action {
  name: string;
  states: string[];
  found: boolean;
  calls: Call[];
}
interface Out {
  game: string;
  code_version: string;
  code_files: string[];
  state: { name: string; possibleactions: string[] };
  actions: Action[];
  dynamic_calls?: Call[];
  how_to_send: string;
}

const call = async (args: Record<string, unknown> = {}, o: { modules?: boolean; code?: Record<string, string> } = {}) => {
  h = await harnessFor(routes(o.modules ?? true), o.code ?? { [`${BASE}modules/js/Game.js`]: CODE });
  const res = await h.harness.callTool('bga_game_actions', { table_id: TABLE_ID, ...args });
  return { res, out: res.isError ? undefined : parseToolResult<Out>(res) };
};

describe('bga_game_actions', () => {
  it('lists the current state\'s actions with the arguments the game\'s code sends', async () => {
    const { out } = await call();
    expect(out!.game).toBe('racer');
    expect(out!.code_version).toBe('261007-1450');
    expect(out!.code_files).toEqual(['modules/js/Game.js']);
    expect(out!.state).toEqual({ name: 'planification', possibleactions: ['actPlan', 'actGiveUp'] });
    const plan = out!.actions.find((a) => a.name === 'actPlan')!;
    expect(plan.found).toBe(true);
    expect(plan.states).toEqual(['planification']);
    expect(plan.calls[0]!.args).toEqual([{ name: 'cardIds', json: true }]);
    expect(plan.calls[0]!.snippet).toContain('getSelection');
    expect(out!.actions.find((a) => a.name === 'actGiveUp')!.found).toBe(false);
    expect(out!.how_to_send).toMatch(/bga_perform_action/);
    expect(out!.how_to_send).toMatch(/JSON/);
  });

  it('one action, from any state', async () => {
    const { out } = await call({ action: 'actReact' });
    expect(out!.actions).toHaveLength(1);
    expect(out!.actions[0]).toMatchObject({ name: 'actReact', states: ['react'], found: true });
    expect(out!.actions[0]!.calls[0]!.args).toEqual([{ name: 'symbol' }, { name: 'entries', json: true }]);
    expect(out!.actions[0]!.calls[0]!.via).toMatchObject({ method: 'react', params: ['e', 't'] });
    expect(out!.actions[0]!.calls[0]!.via!.callers[0]).toContain('this.react("cooldown"');
  });

  it('all_states lists every action of every state, one call each', async () => {
    const { out } = await call({ all_states: true });
    expect(out!.actions.map((a) => a.name).sort()).toEqual(['actGiveUp', 'actPassReact', 'actPlan', 'actReact', 'actRowA']);
    for (const a of out!.actions) expect(a.calls.length).toBeLessThanOrEqual(1);
  });

  it('an action sent under a variable name: the calls that do so are listed, so their snippets show it', async () => {
    const { out } = await call({ action: 'actRowA' });
    expect(out!.actions[0]!.calls.some((c) => c.args.length > 0)).toBe(false);
    expect(out!.dynamic_calls![0]!.args).toEqual([{ name: 'row_id' }]);
    expect(out!.dynamic_calls![0]!.snippet).toContain('actRowA');
  });

  it('a classic game\'s code is <game>.js', async () => {
    const { out } = await call({}, { modules: false, code: { [`${BASE}racer.js`]: CODE } });
    expect(out!.code_files).toEqual(['racer.js']);
    expect(out!.actions.find((a) => a.name === 'actPlan')!.found).toBe(true);
  });

  it('the code is read once per game version', async () => {
    h = await harnessFor(routes(), { [`${BASE}modules/js/Game.js`]: CODE });
    await h.harness.callTool('bga_game_actions', { table_id: TABLE_ID });
    const after = h.codeAsked.length;
    await h.harness.callTool('bga_game_actions', { table_id: TABLE_ID, action: 'actReact' });
    expect(h.codeAsked.length).toBe(after);
    expect(h.codeAsked.every((u) => u.startsWith('https://x.boardgamearena.net/'))).toBe(true);
  });

  it('the game page is read once per table for 5 minutes, by bga_game_actions and bga_search_game_code alike', async () => {
    let now = 1_800_000_000_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      h = await harnessFor(routes(), { [`${BASE}modules/js/Game.js`]: CODE });
      const pageReads = () => h!.transport.calls.filter((c) => c.path.split('?')[0] === PAGE_PATH).length;
      await h.harness.callTool('bga_game_actions', { table_id: TABLE_ID });
      expect(pageReads()).toBe(1);
      const code = h.codeAsked.length;
      await h.harness.callTool('bga_game_actions', { table_id: TABLE_ID, action: 'actReact' });
      await h.harness.callTool('bga_search_game_code', { table_id: TABLE_ID, query: 'actPlan' });
      expect(pageReads()).toBe(1);
      expect(h.codeAsked.length).toBe(code);
      // After 5 minutes the page is read again (a new release may have changed the version).
      now += 5 * 60_000 + 1;
      const res = await h.harness.callTool('bga_search_game_code', { table_id: TABLE_ID, query: 'actPlan' });
      expect(res.isError).toBeFalsy();
      expect(pageReads()).toBe(2);
    } finally {
      clock.mockRestore();
    }
  });

  it('a page that names no code version is not remembered: the next call reads the page again', async () => {
    h = await harnessFor({ ...routes(), [PAGE_PATH]: { status: 200, body: '<html>maintenance</html>' } });
    await h.harness.callTool('bga_game_actions', { table_id: TABLE_ID });
    await h.harness.callTool('bga_game_actions', { table_id: TABLE_ID });
    expect(h.transport.calls.filter((c) => c.path.split('?')[0] === PAGE_PATH)).toHaveLength(2);
  });

  it('a page that names no code version is an error with a hint', async () => {
    h = await harnessFor({ ...routes(), [PAGE_PATH]: { status: 200, body: '<html>maintenance</html>' } });
    const res = await h.harness.callTool('bga_game_actions', { table_id: TABLE_ID });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toMatch(/version/i);
  });

  it('sends no game action', async () => {
    const { res } = await call();
    expect(res.isError).toBeFalsy();
    expect(h!.transport.apiCalls.filter((c) => /\/act\w+\.html/.test(c.path))).toEqual([]);
  });
});

describe('bga_game_actions at a game this MCP knows', () => {
  it('puts the known, live-verified arguments ahead of what the code suggests, with the game\'s notes', async () => {
    const BASE6 = 'https://x.boardgamearena.net/data/themereleases/current/games/sechsnimmt/261007-1450/';
    const gd6 = frameworkGamedatas({ stateId: 3, stateName: 'cardSelect', type: 'multipleactiveplayer', possibleactions: ['actCardSelect'] });
    h = await harnessFor(
      {
        [TABLE_PATH]: ok(tableRecord({ game_name: 'sechsnimmt', game_id: '1008' })),
        '/1/sechsnimmt/sechsnimmt/gamedatas.html': ok({ data: gd6 }),
        '/1/sechsnimmt': { status: 200, body: `<html><script>g_gamethemeurl="${BASE6}";</script></html>` },
      },
      { [`${BASE6}sechsnimmt.js`]: 'pick(e){this.bgaPerformAction("actCardSelect",{card_id:e.id})}' },
    );
    const out = parseToolResult<Out & { game_notes: string[]; actions: Array<Action & { known?: Record<string, unknown> }> }>(
      await h.harness.callTool('bga_game_actions', { table_id: TABLE_ID }),
    );
    expect(out.actions[0]!.known).toMatchObject({ verified: true, typed_tool: 'bga_sechsnimmt_play_card' });
    expect(JSON.stringify(out.actions[0]!.known)).toMatch(/not its number/);
    expect(out.game_notes.join(' ')).toMatch(/private/);
  });

  it('an unknown game has no known specs', async () => {
    const { out } = await call();
    expect(out!.actions.every((a) => !('known' in a))).toBe(true);
  });
});
