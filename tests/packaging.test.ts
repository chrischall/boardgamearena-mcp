import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { harnessFor } from './helpers.js';

/**
 * Things that otherwise fail only once a tag exists: provenance needs
 * `repository.url`; `files` must ship the skills and mint.yaml (an npm-sourced
 * mcp-host registration reads the TARBALL); manifest.json's tool roster must
 * match what the server registers, in both directions; and every versioned
 * file starts at the 0.0.0 seed with release-please cutting 0.1.0 first.
 */
const read = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const pkg = read('../package.json') as {
  name: string;
  version: string;
  mcpName: string;
  repository: { url: string };
  files: string[];
  bin: Record<string, string>;
};

let registered: Array<{ name: string; description?: string }>;
let h: Awaited<ReturnType<typeof harnessFor>>;
beforeAll(async () => {
  h = await harnessFor();
  registered = (await h.harness.client.listTools()).tools;
});
afterAll(async () => {
  await h?.harness.close();
});

describe('packaging', () => {
  it('is the unscoped boardgamearena-mcp package', () => {
    expect(pkg.name).toBe('boardgamearena-mcp');
    expect(pkg.mcpName).toBe('io.github.chrischall/boardgamearena-mcp');
  });

  it('declares the repository for npm provenance', () => {
    expect(pkg.repository.url).toBe('git+https://github.com/chrischall/boardgamearena-mcp.git');
  });

  it('ships the skills and mint.yaml in the npm tarball', () => {
    expect(pkg.files).toEqual(
      expect.arrayContaining(['dist', 'skills', 'mint.yaml', 'server.json', '.claude-plugin', '.mcp.json']),
    );
  });

  it('has a single bin pointing at the bundle', () => {
    expect(pkg.bin).toEqual({ 'boardgamearena-mcp': 'dist/bundle.js' });
  });

  it('manifest.json lists exactly the registered tools, each with a description', () => {
    const manifest = read('../manifest.json') as { tools: Array<{ name: string; description: string }> };
    expect(manifest.tools.map((t) => t.name).sort()).toEqual(registered.map((t) => t.name).sort());
    expect(manifest.tools.filter((t) => !t.description.trim())).toEqual([]);
  });

  it('every registered tool has a description and the bga_ prefix', () => {
    expect(registered.filter((t) => !t.description?.trim()).map((t) => t.name)).toEqual([]);
    expect(registered.filter((t) => !t.name.startsWith('bga_')).map((t) => t.name)).toEqual([]);
  });

  it('server.json description fits the registry limit', () => {
    expect((read('../server.json') as { description: string }).description.length).toBeLessThanOrEqual(100);
  });

  it('every versioned file agrees with package.json', () => {
    const manifest = read('../manifest.json') as { version: string };
    const server = read('../server.json') as { version: string; packages: Array<{ version: string; identifier: string }> };
    const plugin = read('../.claude-plugin/plugin.json') as { version: string };
    const market = read('../.claude-plugin/marketplace.json') as {
      metadata: { version: string };
      plugins: Array<{ version: string }>;
    };
    expect(manifest.version).toBe(pkg.version);
    expect(server.version).toBe(pkg.version);
    expect(server.packages.map((p) => [p.identifier, p.version])).toEqual([[pkg.name, pkg.version]]);
    expect(plugin.version).toBe(pkg.version);
    expect(market.metadata.version).toBe(pkg.version);
    expect(market.plugins.map((p) => p.version)).toEqual([pkg.version]);
  });

  it('release-please cuts 0.1.0 first and keeps its manifest in step with package.json, bumping every versioned file', () => {
    const cfg = read('../release-please-config.json') as {
      packages: Record<string, { 'package-name': string; 'initial-version': string; 'bump-minor-pre-major': boolean; 'extra-files': unknown[] }>;
    };
    const root = cfg.packages['.']!;
    expect(root['package-name']).toBe('boardgamearena-mcp');
    expect(root['initial-version']).toBe('0.1.0');
    expect(root['bump-minor-pre-major']).toBe(true);
    // The manifest starts at 0.0.0 and each release PR bumps it with package.json, so pin the pair, not a value.
    const pkg = read('../package.json') as { version: string };
    expect(read('../.release-please-manifest.json')).toEqual({ '.': pkg.version });
    const paths = root['extra-files'].map((f) => (typeof f === 'string' ? f : (f as { path: string }).path));
    expect(new Set(paths)).toEqual(
      new Set(['manifest.json', 'server.json', '.claude-plugin/plugin.json', '.claude-plugin/marketplace.json', 'src/version.ts']),
    );
  });
});
