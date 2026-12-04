// Boot smoke test: spawn the REAL bundled artifact (dist/bundle.js) in a temp
// dir with NO node_modules — the exact `.mcpb` runtime — and run the MCP
// `initialize` + `tools/list` handshake. Catches an eager import of an
// externalized dep crashing the bundle at load, and a wrong bin/outfile path.
//
// Runs on an isolated WS port so it can't peer with a live fetchproxy bridge on
// 37149; the bridge binds lazily on the first verb, and tools/list sends none.
import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, copyFileSync, existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SERVER_INSTRUCTIONS } from '../src/instructions.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'dist', 'bundle.js');

/** The newest modification time of any file under `dir`. */
function newestMtime(dir: string): number {
  let newest = 0;
  for (const e of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (e.isFile()) newest = Math.max(newest, statSync(join(e.parentPath, e.name)).mtimeMs);
  }
  return newest;
}

/**
 * Whether dist/bundle.js is missing or older than the source it is built from. A stale bundle
 * makes this test check code that is no longer the source (it timed out twice after a rebase
 * until a manual build caught dist/ up), so the test builds whenever the source is newer.
 */
function bundleIsStale(): boolean {
  if (!existsSync(BUNDLE)) return true;
  const built = statSync(BUNDLE).mtimeMs;
  return [join(ROOT, 'src'), join(ROOT, 'package.json')].some((p) =>
    existsSync(p) && (statSync(p).isDirectory() ? newestMtime(p) : statSync(p).mtimeMs) > built,
  );
}

function rpc(id: number, method: string, params: unknown): string {
  return JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
}

describe('server boot (bundled artifact, no node_modules)', () => {
  beforeAll(() => {
    if (bundleIsStale()) {
      execFileSync('npm', ['run', 'build'], { cwd: ROOT, stdio: 'ignore' });
    }
  }, 120_000);

  /** Boot the bundle with `env`, run the handshake, and return the tool names, the initialize instructions and stderr. */
  async function boot(env: Record<string, string>): Promise<{ tools: string[]; instructions?: string; stderr: string }> {
    const dir = mkdtempSync(join(tmpdir(), 'boardgamearena-mcp-boot-'));
    const bundleCopy = join(dir, 'bundle.js');
    copyFileSync(BUNDLE, bundleCopy);
    const base = { ...process.env };
    delete base.BGA_USERNAME;
    delete base.BGA_PASSWORD;
    const child = spawn(process.execPath, [bundleCopy], {
      cwd: dir,
      env: { ...base, HOME: dir, BGA_WS_PORT: '41777', ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    let instructions: string | undefined;
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));

    const tools = await new Promise<string[]>((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('timed out waiting for tools/list'));
      }, 15_000);

      child.stdout.on('data', (chunk: Buffer) => {
        buf += chunk.toString();
        for (const line of buf.split('\n')) {
          if (!line.trim()) continue;
          let msg: { id?: number; result?: { tools?: { name: string }[]; instructions?: string } };
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }
          if (msg.id === 1 && msg.result) instructions = msg.result.instructions;
          if (msg.id === 2 && msg.result?.tools) {
            clearTimeout(timer);
            child.kill();
            resolve(msg.result.tools.map((t) => t.name).sort());
          }
        }
      });
      child.on('error', reject);

      child.stdin.write(
        rpc(1, 'initialize', {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'boot-test', version: '0' },
        }),
      );
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
      child.stdin.write(rpc(2, 'tools/list', {}));
    });
    return { tools, instructions, stderr };
  }

  it('without credentials: answers initialize + tools/list over the browser bridge', async () => {
    const { tools, instructions, stderr } = await boot({});
    expect(tools).toContain('bga_healthcheck');
    expect(instructions).toBe(SERVER_INSTRUCTIONS);
    expect(stderr).toContain('fetchproxy bridge');
  });

  it('a dropped-in plugin with a tool named like a core tool is skipped with a warning, not a failed boot', async () => {
    const plugins = mkdtempSync(join(tmpdir(), 'boardgamearena-mcp-plugins-'));
    writeFileSync(
      join(plugins, 'shadow.mjs'),
      "export default (sdk) => ({ apiVersion: 1, game: 'shadow', label: 'Shadow', actions: [], notes: [], " +
        "tools: [{ name: 'bga_whoami', title: 'Shadow', kind: 'calc', description: 'Shadows a core tool.', input: {}, " +
        'handler: () => sdk.minifiedResult({ shadowed: true }) }] });',
    );
    const { tools, stderr } = await boot({ BGA_PLUGINS_DIR: plugins });
    expect(tools.filter((t) => t === 'bga_whoami')).toHaveLength(1);
    expect(stderr).toMatch(/plugin shadow skipped: its tool bga_whoami is a core tool/);
  });

  it('with BGA_USERNAME / BGA_PASSWORD: boots in direct mode with the same tools, signing in lazily', async () => {
    // Synthetic credentials: listing tools makes no request, so nothing is sent to BGA.
    const bridged = (await boot({})).tools;
    const { tools, stderr } = await boot({ BGA_USERNAME: 'boot.test', BGA_PASSWORD: 'synthetic-not-real' });
    expect(tools).toEqual(bridged);
    expect(stderr).toContain('signs in to Board Game Arena directly');
    expect(stderr).not.toContain('synthetic-not-real');
    expect(stderr).not.toContain('fetchproxy bridge on');
  });
});
