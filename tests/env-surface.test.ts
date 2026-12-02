import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The server's env knobs, as documented in mint.yaml's `env:` list, must be
 * settable on every install path with the same required flag: manifest.json
 * (.mcpb, wired through user_config) and server.json (MCP registry). There is
 * no required config: with BGA_USERNAME / BGA_PASSWORD the server signs in itself
 * (the default), and without them it uses the signed-in browser through the
 * bridge. The other knobs are the bridge port and where game plugins live.
 */
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

const EXPECTED: Record<string, boolean> = {
  BGA_USERNAME: false,
  BGA_PASSWORD: false,
  BGA_WS_PORT: false,
  BGA_PLUGINS_DIR: false,
};

describe('env surface', () => {
  it('mint.yaml documents exactly the expected vars', () => {
    const names = [...read('../mint.yaml').matchAll(/^\s+- name: (BGA_[A-Z_]+)$/gm)].map((m) => m[1]);
    expect(names.sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it('server.json declares each with the right isRequired', () => {
    const json = JSON.parse(read('../server.json')) as {
      packages: Array<{ environmentVariables: Array<{ name: string; isRequired?: boolean }> }>;
    };
    const decls = Object.fromEntries(
      json.packages.flatMap((p) => p.environmentVariables).map((v) => [v.name, v.isRequired === true]),
    );
    expect(decls).toEqual(EXPECTED);
  });

  it('manifest.json wires each through user_config with the right required flag', () => {
    const json = JSON.parse(read('../manifest.json')) as {
      server: { mcp_config: { env: Record<string, string> } };
      user_config: Record<string, { required?: boolean }>;
    };
    const env = json.server.mcp_config.env;
    expect(Object.keys(env).sort()).toEqual(Object.keys(EXPECTED).sort());
    const wired = new Set<string>();
    for (const [name, value] of Object.entries(env)) {
      const key = /^\$\{user_config\.([^}]+)\}$/.exec(value)?.[1];
      expect(key, name).toBeDefined();
      expect(json.user_config[key!], name).toBeDefined();
      expect(json.user_config[key!].required === true, name).toBe(EXPECTED[name]);
      wired.add(key!);
    }
    // No user_config entry is asked of the user and then dropped.
    expect([...wired].sort()).toEqual(Object.keys(json.user_config).sort());
  });

  it('the password is declared secret everywhere, the username is not', () => {
    const y = read('../mint.yaml');
    expect(y).toMatch(/- name: BGA_PASSWORD\n\s+secret: true/);
    expect(y).not.toMatch(/- name: BGA_USERNAME\n\s+secret: true/);
    const server = JSON.parse(read('../server.json')) as {
      packages: Array<{ environmentVariables: Array<{ name: string; isSecret?: boolean }> }>;
    };
    const vars = server.packages.flatMap((p) => p.environmentVariables);
    expect(vars.find((v) => v.name === 'BGA_PASSWORD')?.isSecret).toBe(true);
    expect(vars.find((v) => v.name === 'BGA_USERNAME')?.isSecret).not.toBe(true);
    const manifest = JSON.parse(read('../manifest.json')) as {
      server: { mcp_config: { env: Record<string, string> } };
      user_config: Record<string, { sensitive?: boolean }>;
    };
    const key = (name: string) => /^\$\{user_config\.([^}]+)\}$/.exec(manifest.server.mcp_config.env[name]!)![1]!;
    expect(manifest.user_config[key('BGA_PASSWORD')]!.sensitive).toBe(true);
    expect(manifest.user_config[key('BGA_USERNAME')]!.sensitive).not.toBe(true);
  });

  it('mint.yaml names the slug and allows exactly the hosts this process dials', () => {
    const y = read('../mint.yaml');
    expect(y).toMatch(/^slug: boardgamearena$/m);
    const egress = y.slice(y.indexOf('\negress:'));
    const hosts = [...egress.matchAll(/^\s+- ([a-z0-9.-]+)\s*$/gm)].map((m) => m[1]);
    // The direct sign-in (apex, then the language host it redirects to), plus the public game code
    // and wiki that bga_game_actions / bga_game_rules fetch directly in both modes.
    expect(hosts.sort()).toEqual(['boardgamearena.com', 'en.boardgamearena.com', 'en.doc.boardgamearena.com', 'x.boardgamearena.net']);
  });
});
