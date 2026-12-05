import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkManifestRoster, checkPackaging, checkReleaseFiles } from '@chrischall/mcp-utils/test';
import { harnessFor } from './helpers.js';

/**
 * Things that otherwise fail only once a tag exists, checked with the fleet kit: npm provenance,
 * the tarball's files (an npm-sourced mcp-host registration reads the TARBALL), the plugin's
 * mcpServers, server.json and manifest.json schemas, the manifest's tool roster against what the
 * server registers (both ways), and release-please bumping every versioned file.
 */
const ROOT = join(import.meta.dirname, '..');
const read = (p: string) => JSON.parse(readFileSync(join(ROOT, p), 'utf8'));

let registered: Array<{ name: string }>;
let h: Awaited<ReturnType<typeof harnessFor>>;
beforeAll(async () => {
  h = await harnessFor();
  registered = (await h.harness.client.listTools()).tools;
});
afterAll(async () => {
  await h?.harness.close();
});

describe('packaging', () => {
  it('meets the fleet packaging rules (package.json, plugin, .mcp.json, server.json, manifest.json)', () => {
    expect(checkPackaging({ root: ROOT, requireFiles: ['server.json', '.claude-plugin', '.mcp.json'] })).toEqual([]);
  });

  it('manifest.json and the README list exactly the registered tools, each bga_-prefixed', () => {
    expect(checkManifestRoster({ root: ROOT, registered, readme: true, prefix: 'bga' })).toEqual([]);
  });

  it('release-please bumps every versioned file, in step with package.json', () => {
    expect(checkReleaseFiles({ root: ROOT })).toEqual([]);
  });

  it('is the unscoped boardgamearena-mcp package, with its single bin the bundle', () => {
    const pkg = read('package.json');
    expect(pkg.name).toBe('boardgamearena-mcp');
    expect(pkg.mcpName).toBe('io.github.chrischall/boardgamearena-mcp');
    expect(pkg.bin).toEqual({ 'boardgamearena-mcp': 'dist/bundle.js' });
  });

  it('release-please cuts minor bumps before 1.0', () => {
    expect(read('release-please-config.json').packages['.']['bump-minor-pre-major']).toBe(true);
  });
});
