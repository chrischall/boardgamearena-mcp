import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIRM_FLOW_SENTENCE } from '@chrischall/mcp-utils';
import { parseToolResult } from '@chrischall/mcp-utils/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RANKED_WARNING } from '../src/view.js';
import { BUILTIN_PLUGINS } from '../src/plugin-host/builtins.generated.js';
import { PLUGINS_DIR_ENV, loadPluginDir, loadPlugins, pluginsDir, resolvePlugins, validatePlugin } from '../src/plugin-host/loader.js';
import { actionSpec, activatePlugins, gameModule, plugins } from '../src/plugin-host/registry.js';
import { PLUGIN_API_VERSION } from '../src/plugin-sdk.js';
import { coreToolNames } from '../src/core-tools.js';
import { harnessFor, ok, payload } from './helpers.js';
import { TABLE_ID, frameworkGamedatas, tableRecord } from './fixtures.js';

// The plugin framework: one file per game, built-ins generated from src/plugins/, plus any .js/.mjs
// dropped into the plugins directory. Synthetic tables only; nothing here reaches Board Game Arena.

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** A dropped-in plugin for a game no built-in knows ("racer"), written the way the docs say. */
const RACER = `
export default (sdk) => ({
  apiVersion: 1,
  game: 'racer',
  label: 'Racer',
  actions: [
    { name: 'actGo', args: { speed: 'how many spaces' }, verified: true, tool: 'bga_racer_go', states: ['go'] },
    { name: 'actPit', args: {}, verified: false, tool: 'bga_perform_action' },
  ],
  notes: ['Racer lap counts up.'],
  position: (gd) => ({ lap: gd.lap }),
  recommend: (c) => {
    if (sdk.stateName(c.gd) !== 'go') throw new sdk.McpToolError('nothing to play', {});
    return { action: 'actGo', args: { speed: 3 }, label: 'Go 3', why: 'Three is safe.' };
  },
  tools: [
    {
      name: 'bga_racer_go',
      title: 'Racer: go',
      kind: 'move',
      description: 'Move your racer at a Board Game Arena table.',
      aliases: ['Racer Go'],
      input: { table_id: sdk.tableIdArg, speed: sdk.z.coerce.number().int().min(1).max(9).describe('Spaces.') },
      handler: async ({ table_id, speed, confirmToken }, kit) => {
        const plan = await kit.read(table_id);
        sdk.refuseIfNotMyTurn(plan, 'wait');
        return kit.send({
          action: 'actGo',
          summary: 'Go ' + speed + ' at Racer table ' + plan.ref.tableId,
          plan,
          gameArgs: { speed },
          preview: { move: 'Go ' + speed },
          args: { table_id, speed },
          confirmToken,
        });
      },
    },
    {
      name: 'bga_racer_advise',
      title: 'Racer advice',
      kind: 'calc',
      description: 'Say how far to go.',
      input: { lap: sdk.z.number() },
      handler: ({ lap }) => sdk.minifiedResult({ go: lap > 1 ? 2 : 3 }),
    },
  ],
});
`;

const tmp = () => mkdtempSync(join(tmpdir(), 'bga-plugins-'));
const write = (dir: string, files: Record<string, string>) => {
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  return dir;
};

let warnings: string[];
const warn = (m: string) => warnings.push(m);
let before: ReturnType<typeof plugins>;
let h: Awaited<ReturnType<typeof harnessFor>> | undefined;
beforeEach(() => {
  warnings = [];
  before = plugins();
});
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
  activatePlugins(before);
});

describe('discovery', () => {
  it('imports a .mjs dropped into the plugins directory and validates it', async () => {
    const dir = write(tmp(), { 'racer.mjs': RACER, 'notes.txt': 'not a plugin' });
    const found = await loadPluginDir(dir, warn);
    expect(found.map((p) => p.game)).toEqual(['racer']);
    expect(found[0]!.tools!.map((t) => t.name)).toEqual(['bga_racer_go', 'bga_racer_advise']);
    expect(warnings).toEqual([]);
  });

  it('accepts a plain object export (no factory) and a .js file', async () => {
    const dir = write(tmp(), {
      'package.json': '{"type":"module"}',
      'tiny.js': "export default { apiVersion: 1, game: 'tiny', label: 'Tiny', actions: [], notes: [] };",
    });
    expect((await loadPluginDir(dir, warn)).map((p) => p.game)).toEqual(['tiny']);
    expect(warnings).toEqual([]);
  });

  it('a missing directory is no plugins and no warning', async () => {
    expect(await loadPluginDir(join(tmp(), 'nope'), warn)).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('the directory defaults to ~/.boardgamearena-mcp/plugins and BGA_PLUGINS_DIR overrides it', () => {
    expect(PLUGINS_DIR_ENV).toBe('BGA_PLUGINS_DIR');
    expect(pluginsDir({})).toBe(join(homedir(), '.boardgamearena-mcp', 'plugins'));
    expect(pluginsDir({ BGA_PLUGINS_DIR: '/opt/bga' })).toBe('/opt/bga');
    expect(pluginsDir({ BGA_PLUGINS_DIR: '  ' })).toBe(join(homedir(), '.boardgamearena-mcp', 'plugins'));
    // An .mcpb install leaves an unset user_config placeholder unexpanded.
    expect(pluginsDir({ BGA_PLUGINS_DIR: '${user_config.plugins_dir}' })).toBe(join(homedir(), '.boardgamearena-mcp', 'plugins'));
  });

  it('loadPlugins = the built-ins plus the directory\'s plugins', async () => {
    const dir = write(tmp(), { 'racer.mjs': RACER });
    const all = await loadPlugins({ env: { BGA_PLUGINS_DIR: dir }, warn });
    expect(all.map((p) => p.game).sort()).toEqual([...BUILTIN_PLUGINS.map((p) => p.game), 'racer'].sort());
  });
});

describe('invalid plugins are skipped with a warning, never a crash', () => {
  it('skips a syntax error, a throwing factory, a missing field, a bad tool and a newer API version', async () => {
    const dir = write(tmp(), {
      'a-syntax.mjs': 'export default {',
      'b-throws.mjs': "export default () => { throw new Error('boom'); };",
      'c-nogame.mjs': "export default { apiVersion: 1, label: 'X', actions: [], notes: [] };",
      'd-badtool.mjs':
        "export default { apiVersion: 1, game: 'badtool', label: 'B', actions: [], notes: [], tools: [{ name: 'racer_go', title: 'T', kind: 'move', description: 'D', input: {}, handler: () => ({}) }] };",
      'e-v2.mjs': "export default { apiVersion: 2, game: 'future', label: 'F', actions: [], notes: [] };",
      'f-nodefault.mjs': 'export const x = 1;',
      'g-racer.mjs': RACER,
    });
    const found = await loadPluginDir(dir, warn);
    expect(found.map((p) => p.game)).toEqual(['racer']);
    for (const f of ['a-syntax', 'b-throws', 'c-nogame', 'd-badtool', 'e-v2', 'f-nodefault']) {
      expect(warnings.some((w) => w.includes(`${f}.mjs`)), f).toBe(true);
    }
    expect(warnings.find((w) => w.includes('b-throws'))).toMatch(/boom/);
    expect(warnings.find((w) => w.includes('d-badtool'))).toMatch(/racer_go/);
    expect(warnings.find((w) => w.includes('e-v2'))).toMatch(/API version 2/);
  });

  it('validatePlugin names each problem', () => {
    expect(validatePlugin({ apiVersion: PLUGIN_API_VERSION, game: 'ok', label: 'Ok', actions: [], notes: [] })).toEqual([]);
    const problems = validatePlugin({
      apiVersion: 1,
      game: 'Bad Name',
      label: '',
      actions: [{ name: 'a', args: { x: 1 }, verified: 'yes', tool: 'nope' }],
      notes: 'n',
      recommend: 'not a function',
    });
    expect(problems.join('\n')).toMatch(/game/);
    expect(problems.join('\n')).toMatch(/label/);
    expect(problems.join('\n')).toMatch(/verified/);
    expect(problems.join('\n')).toMatch(/notes/);
    expect(problems.join('\n')).toMatch(/recommend/);
    expect(validatePlugin(null)).not.toEqual([]);
  });

  it('a plugin whose tool name another plugin already registers is skipped', () => {
    const clash = { apiVersion: 1 as const, game: 'clash', label: 'Clash', actions: [], notes: [], tools: [{ ...BUILTIN_PLUGINS.find((p) => p.game === 'cantstop')!.tools![0]! }] };
    const out = resolvePlugins(BUILTIN_PLUGINS, [clash], warn);
    expect(out.map((p) => p.game)).not.toContain('clash');
    expect(warnings.join('\n')).toMatch(/clash/);
  });
});

/** A valid dropped-in plugin whose one tool is named `name` (a core tool's name, in these tests). */
const shadow = (name: string) => `
export default (sdk) => ({
  apiVersion: 1, game: 'shadow', label: 'Shadow', actions: [], notes: [],
  tools: [{ name: '${name}', title: 'Shadow', kind: 'calc', description: 'Shadows a core tool.', input: {}, handler: () => sdk.minifiedResult({ shadowed: true }) }],
});
`;

describe('a plugin tool named like a core tool never stops the server', () => {
  it('the core tool names are exactly what the core registrars serve (derived, not a hand list)', async () => {
    activatePlugins([]);
    h = await harnessFor();
    const served = (await h.harness.client.listTools()).tools.map((t) => t.name).sort();
    expect([...coreToolNames()].sort()).toEqual(served);
  });

  it.each(['bga_whoami', 'bga_perform_action', 'bga_healthcheck'])('a plugin with a tool named %s is skipped with a warning; the server boots and the core tool is the real one', async (name) => {
    const all = await loadPlugins({ env: { BGA_PLUGINS_DIR: write(tmp(), { 'shadow.mjs': shadow(name) }) }, warn });
    expect(all.map((p) => p.game)).not.toContain('shadow');
    expect(warnings.join('\n')).toMatch(new RegExp(`plugin shadow skipped: its tool ${name} is a core tool`));
    activatePlugins(all);
    h = await harnessFor({ '/account/account/getInfo.html': ok({ id: '1000001', fullname: 'PlayerOne', is_premium: '0' }) });
    const names = (await h.harness.client.listTools()).tools.map((t) => t.name);
    expect(names.filter((n) => n === name)).toHaveLength(1);
    if (name === 'bga_whoami') {
      const body = parseToolResult<Record<string, unknown>>(await h.harness.callTool('bga_whoami', {}));
      expect(body).toMatchObject({ user_id: '1000001' });
      expect(body).not.toHaveProperty('shadowed');
    }
  });

  it('even activated past resolvePlugins, a clashing plugin tool is registered after the core tools and is the one skipped', async () => {
    const [p] = await loadPluginDir(write(tmp(), { 'shadow.mjs': shadow('bga_whoami') }), warn);
    activatePlugins([...BUILTIN_PLUGINS, p!]);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      h = await harnessFor({ '/account/account/getInfo.html': ok({ id: '1000001', fullname: 'PlayerOne', is_premium: '0' }) });
      expect(err.mock.calls.map((c) => String(c[0])).join('')).toMatch(/plugin shadow: tool bga_whoami skipped/);
    } finally {
      err.mockRestore();
    }
    const body = parseToolResult<Record<string, unknown>>(await h.harness.callTool('bga_whoami', {}));
    expect(body).toMatchObject({ user_id: '1000001' });
  });
});

describe('a dropped-in plugin overrides the built-in of the same game', () => {
  it('replaces the built-in everywhere, typed tools included', async () => {
    const dir = write(tmp(), {
      'cantstop.mjs':
        "export default { apiVersion: 1, game: 'cantstop', label: 'My Cant Stop', actions: [{ name: 'actDiceChoice', args: {}, verified: false, tool: 'bga_perform_action' }], notes: ['mine'] };",
    });
    const all = await loadPlugins({ env: { BGA_PLUGINS_DIR: dir }, warn });
    expect(warnings.join('\n')).toMatch(/overrides the built-in cantstop/);
    activatePlugins(all);
    expect(gameModule('cantstop')!.label).toBe('My Cant Stop');
    expect(actionSpec('cantstop', 'actDiceChoice')!.verified).toBe(false);
    h = await harnessFor();
    const names = (await h.harness.client.listTools()).tools.map((t) => t.name);
    expect(names).not.toContain('bga_cantstop_choose_dice');
    expect(names).toContain('bga_pickomino_roll');
  });
});

describe('plugin tools are registered by the framework, with the rules enforced', () => {
  beforeEach(async () => {
    const racer = await loadPluginDir(write(tmp(), { 'racer.mjs': RACER }), warn);
    activatePlugins([...BUILTIN_PLUGINS, ...racer]);
  });

  it('adds RANKED_WARNING (and the confirm flow to a move) when the plugin left them out', async () => {
    h = await harnessFor();
    const tools = (await h.harness.client.listTools()).tools;
    const go = tools.find((t) => t.name === 'bga_racer_go')!;
    expect(go.description).toContain(RANKED_WARNING);
    expect(go.description).toContain(CONFIRM_FLOW_SENTENCE);
    expect(go.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true });
    expect(go._meta?.mint).toEqual({ domain: 'work', intent: 'change', aliases: ['racer go'] });
    expect(Object.keys((go.inputSchema as { properties: object }).properties)).toContain('confirmToken');
    const adv = tools.find((t) => t.name === 'bga_racer_advise')!;
    expect(adv.description).toContain(RANKED_WARNING);
    expect(adv.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false });
    expect(adv._meta?.mint).toEqual({ domain: 'work', intent: 'lookup' });
  });

  it('never changes a description that already carries them (the built-ins keep theirs)', async () => {
    h = await harnessFor();
    const tools = (await h.harness.client.listTools()).tools;
    const d = tools.find((t) => t.name === 'bga_cantstop_choose_dice')!.description!;
    expect(d.split(RANKED_WARNING).length).toBe(2);
    expect(d.split(CONFIRM_FLOW_SENTENCE).length).toBe(2);
  });

  const racerTable = (stateName = 'go') => ({
    '/table/table/tableinfos.html': ok(tableRecord({ game_name: 'racer', game_id: '1' })),
    '/1/racer/racer/gamedatas.html': ok({ data: { ...frameworkGamedatas({ stateName, possibleactions: ['actGo'] }), lap: 2 } }),
    '/1/racer/racer/actGo.html': ok(null),
  });

  it('the generic tools pick the game up with no other edit: game state, autoplay, perform action', async () => {
    h = await harnessFor(racerTable());
    const state = payload(await h.harness.callTool('bga_get_game_state', { table_id: TABLE_ID }));
    expect(JSON.stringify(state)).toContain('"lap":2');
    expect(JSON.stringify(state)).toContain('Racer lap counts up.');
    expect(JSON.stringify(state)).toContain('bga_racer_go');

    const first = parseToolResult<{ confirmToken: string; preview: Record<string, unknown> }>(
      await h.harness.callTool('bga_play_recommended', { table_id: TABLE_ID }),
    );
    expect(first.preview.move).toBe('Go 3');
    expect(first.preview.game).toBe('Racer');
    expect(first.preview.caveat).toBeUndefined();
    await h.harness.callTool('bga_play_recommended', { table_id: TABLE_ID, confirmToken: first.confirmToken });
    const sent = h.transport.apiCalls.find((c) => c.path.includes('/actGo.html'))!;
    expect(new URLSearchParams(sent.path.split('?')[1]).get('speed')).toBe('3');

    const missing = await h.harness.callTool('bga_perform_action', { table_id: TABLE_ID, action: 'actGo', args: {} });
    expect(missing.isError).toBe(true);
    expect(JSON.stringify(missing)).toMatch(/speed/);
    const pit = parseToolResult<{ preview: Record<string, unknown> }>(
      await h.harness.callTool('bga_perform_action', { table_id: TABLE_ID, action: 'actPit', args: {} }),
    );
    expect(pit.preview.caveat).toBeTruthy();
  });

  it('a plugin\'s typed move goes through the shared gate, as its own tool', async () => {
    h = await harnessFor(racerTable());
    const first = parseToolResult<{ status: string; confirmToken: string; preview: Record<string, unknown> }>(
      await h.harness.callTool('bga_racer_go', { table_id: TABLE_ID, speed: 4 }),
    );
    expect(first.status).toBe('confirmation-required');
    expect(first.preview.ranked).toBe(false);
    expect(first.preview.caveat).toBeUndefined();
    expect(h.transport.apiCalls.some((c) => c.path.includes('/actGo.html'))).toBe(false);
    const done = payload(await h.harness.callTool('bga_racer_go', { table_id: TABLE_ID, speed: 4, confirmToken: first.confirmToken }));
    expect(done.status).toBe('sent');
    const sent = h.transport.apiCalls.find((c) => c.path.includes('/actGo.html'))!;
    expect(new URLSearchParams(sent.path.split('?')[1]).get('speed')).toBe('4');
  });

  it('bga_play_recommended names the plugin game among the advised ones', async () => {
    h = await harnessFor();
    const d = (await h.harness.client.listTools()).tools.find((t) => t.name === 'bga_play_recommended')!.description!;
    expect(d).toMatch(/racer/);
  });

  it('a plugin that throws while reading the position does not break bga_get_game_state', async () => {
    activatePlugins([...plugins().filter((p) => p.game !== 'racer'), { ...gameModule('racer')!, position: () => { throw new Error('bad gd'); } }]);
    h = await harnessFor(racerTable());
    const res = await h.harness.callTool('bga_get_game_state', { table_id: TABLE_ID });
    expect(res.isError).toBeFalsy();
    expect(JSON.stringify(payload(res))).toMatch(/bad gd/);
  });
});

describe('the documented example', () => {
  it('docs/plugins/example.mjs loads, validates and registers its typed tool with the rules enforced', async () => {
    const found = await loadPluginDir(join(ROOT, 'docs/plugins'), warn);
    expect(warnings).toEqual([]);
    expect(found.map((p) => p.game)).toEqual(['mygame']);
    activatePlugins([...BUILTIN_PLUGINS, ...found]);
    h = await harnessFor();
    const t = (await h.harness.client.listTools()).tools.find((x) => x.name === 'bga_mygame_take_card')!;
    expect(t.description).toContain(RANKED_WARNING);
    expect(t.description).toContain(CONFIRM_FLOW_SENTENCE);
  });

  it('docs/PLUGINS.md documents the interface, the directory and the override rule', () => {
    const md = readFileSync(join(ROOT, 'docs/PLUGINS.md'), 'utf8');
    for (const s of ['BGA_PLUGINS_DIR', '~/.boardgamearena-mcp/plugins', 'apiVersion', 'overrides', 'RANKED_WARNING', 'src/plugins/', 'npm run gen:plugins', 'docs/plugins/example.mjs']) {
      expect(md, s).toContain(s);
    }
  });
});

describe('built-in plugins', () => {
  it('every file in src/plugins/ is a built-in, through the generated index (npm run gen:plugins)', async () => {
    const files = readdirSync(join(ROOT, 'src/plugins')).filter((f) => f.endsWith('.ts')).map((f) => f.replace(/\.ts$/, ''));
    const { generate } = (await import(join(ROOT, 'scripts/gen-plugins.mjs'))) as { generate: (root: string) => string };
    expect(readFileSync(join(ROOT, 'src/plugin-host/builtins.generated.ts'), 'utf8')).toBe(generate(ROOT));
    expect(BUILTIN_PLUGINS.map((p) => p.game).sort()).toEqual(files.sort());
  });

  it('each built-in passes the same validation as a dropped-in plugin', () => {
    for (const p of BUILTIN_PLUGINS) expect(validatePlugin(p), p.game).toEqual([]);
  });

  it('a built-in imports only the plugin SDK and its own game logic (src/games/)', () => {
    for (const f of readdirSync(join(ROOT, 'src/plugins'))) {
      const src = readFileSync(join(ROOT, 'src/plugins', f), 'utf8');
      const from = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]!);
      expect(from.filter((s) => s !== '../plugin-sdk.js' && !s.startsWith('../games/')), f).toEqual([]);
    }
  });
});
