// Boot smoke test: spawn the REAL bundled artifact (dist/bundle.js) in a temp
// dir with NO node_modules — the exact `.mcpb` runtime — and run the MCP
// `initialize` + `tools/list` handshake. Catches an eager import of an
// externalized dep crashing the bundle at load, and a wrong bin/outfile path.
//
// Runs on an isolated WS port so it can't peer with a live fetchproxy bridge on
// 37149; the bridge binds lazily on the first verb, and tools/list sends none.
import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, copyFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'dist', 'bundle.js');

function rpc(id: number, method: string, params: unknown): string {
  return JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
}

describe('server boot (bundled artifact, no node_modules)', () => {
  beforeAll(() => {
    if (!existsSync(BUNDLE)) {
      execFileSync('npm', ['run', 'build'], { cwd: ROOT, stdio: 'ignore' });
    }
  }, 120_000);

  it('answers initialize + tools/list', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'boardgamearena-mcp-boot-'));
    const bundleCopy = join(dir, 'bundle.js');
    copyFileSync(BUNDLE, bundleCopy);

    const child = spawn(process.execPath, [bundleCopy], {
      cwd: dir,
      env: { ...process.env, HOME: dir, BGA_WS_PORT: '41777' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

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
          let msg: { id?: number; result?: { tools?: { name: string }[] } };
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }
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

    expect(tools).toContain('bga_healthcheck');
  });
});
