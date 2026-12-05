// Boot smoke test: the fleet kit boots the REAL bundle (dist/bundle.js, the npm bin and the .mcpb
// entry) with node_modules, and a copy of it alone in a temp dir WITHOUT them — the .mcpb runtime —
// and runs the MCP initialize + tools/list handshake. The two cases below it are this server's own:
// a dropped-in plugin that clashes with a core tool, and direct (password) mode.
//
// Runs on an isolated WS port so it can't peer with a live fetchproxy bridge on 37149; the bridge
// binds lazily on the first verb, and tools/list sends none.
import { beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineServerBootSuite, stdioHandshake } from '@chrischall/mcp-utils/test';
import { SERVER_INSTRUCTIONS } from '../src/instructions.js';

const ROOT = join(import.meta.dirname, '..');
const BUNDLE = join(ROOT, 'dist', 'bundle.js');
/** No plugins beyond the built-ins, whatever the machine has in ~/.boardgamearena-mcp/plugins. */
const NO_PLUGINS = mkdtempSync(join(tmpdir(), 'boardgamearena-mcp-noplugins-'));
/** A throwaway HOME, so the bridge's identity load never touches the real one. */
const HOME = mkdtempSync(join(tmpdir(), 'boardgamearena-mcp-home-'));
const ENV = { HOME, BGA_WS_PORT: '41777', BGA_PLUGINS_DIR: NO_PLUGINS };
const BLANK = ['BGA_USERNAME', 'BGA_PASSWORD'];

/** The newest modification time of any file under `dir`. */
function newestMtime(dir: string): number {
  let newest = 0;
  for (const e of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (e.isFile()) newest = Math.max(newest, statSync(join(e.parentPath, e.name)).mtimeMs);
  }
  return newest;
}

/**
 * Whether dist/bundle.js is older than the source it is built from. The kit builds only when the
 * bundle is missing, but a stale one makes this test check code that is no longer the source (it
 * timed out twice after a rebase), so rebuild whenever the source is newer.
 */
function bundleIsStale(): boolean {
  if (!existsSync(BUNDLE)) return false;
  const built = statSync(BUNDLE).mtimeMs;
  return [join(ROOT, 'src'), join(ROOT, 'package.json')].some(
    (p) => existsSync(p) && (statSync(p).isDirectory() ? newestMtime(p) : statSync(p).mtimeMs) > built,
  );
}

beforeAll(() => {
  if (bundleIsStale()) execFileSync('npm', ['run', 'build'], { cwd: ROOT, stdio: 'ignore' });
}, 180_000);

defineServerBootSuite({
  root: ROOT,
  bin: 'dist/bundle.js',
  minTools: 30,
  mustInclude: ['bga_healthcheck', 'bga_list_tables', 'bga_perform_action'],
  blankEnv: BLANK,
  env: ENV,
  instructions: SERVER_INSTRUCTIONS,
});

describe('server boot (this server)', () => {
  const boot = (env: Record<string, string> = {}) =>
    stdioHandshake(BUNDLE, { cwd: ROOT, blankEnv: BLANK, env: { ...ENV, ...env }, timeoutMs: 15_000 });

  it('without credentials: serves through the browser bridge', async () => {
    expect((await boot()).stderr).toContain('fetchproxy bridge on 127.0.0.1:41777');
  }, 30_000);

  it('a dropped-in plugin with a tool named like a core tool is skipped with a warning, not a failed boot', async () => {
    const plugins = mkdtempSync(join(tmpdir(), 'boardgamearena-mcp-plugins-'));
    writeFileSync(
      join(plugins, 'shadow.mjs'),
      "export default (sdk) => ({ apiVersion: 1, game: 'shadow', label: 'Shadow', actions: [], notes: [], " +
        "tools: [{ name: 'bga_whoami', title: 'Shadow', kind: 'calc', description: 'Shadows a core tool.', input: {}, " +
        'handler: () => sdk.minifiedResult({ shadowed: true }) }] });',
    );
    const { names, stderr } = await boot({ BGA_PLUGINS_DIR: plugins });
    expect(names.filter((t) => t === 'bga_whoami')).toHaveLength(1);
    expect(stderr).toMatch(/plugin shadow skipped: its tool bga_whoami is a core tool/);
  }, 30_000);

  it('with BGA_USERNAME / BGA_PASSWORD: boots in direct mode with the same tools, signing in lazily', async () => {
    // Synthetic credentials: listing tools makes no request, so nothing is sent to BGA.
    const bridged = (await boot()).names;
    const { names, stderr } = await stdioHandshake(BUNDLE, {
      cwd: ROOT,
      env: { ...ENV, BGA_USERNAME: 'boot.test', BGA_PASSWORD: 'synthetic-not-real' },
      timeoutMs: 15_000,
    });
    expect([...names].sort()).toEqual([...bridged].sort());
    expect(stderr).toContain('signs in to Board Game Arena directly');
    expect(stderr).not.toContain('synthetic-not-real');
    expect(stderr).not.toContain('fetchproxy bridge on');
  }, 30_000);
});
