import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { loadLocalEnv } from '../src/local-env.js';

/** A fake clone: <root>/dist/bundle.js as the entry, and optionally <root>/.env. */
function clone(envFile?: string): string {
  const root = mkdtempSync(join(tmpdir(), 'bga-local-env-'));
  mkdirSync(join(root, 'dist'));
  if (envFile !== undefined) writeFileSync(join(root, '.env'), envFile);
  return pathToFileURL(join(root, 'dist', 'bundle.js')).href;
}

const KEYS = ['BGA_USERNAME', 'BGA_PASSWORD'] as const;

describe('loadLocalEnv (a .env in the clone root, for running locally)', () => {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it('reads BGA_USERNAME / BGA_PASSWORD from <root>/.env next to dist/', async () => {
    for (const k of KEYS) delete process.env[k];
    await expect(loadLocalEnv(clone('BGA_USERNAME=player.one\nBGA_PASSWORD=synthetic-pw\n'))).resolves.toBe(true);
    expect(process.env.BGA_USERNAME).toBe('player.one');
    expect(process.env.BGA_PASSWORD).toBe('synthetic-pw');
  });

  it('real environment variables win over the file', async () => {
    process.env.BGA_USERNAME = 'from-the-host';
    delete process.env.BGA_PASSWORD;
    await loadLocalEnv(clone('BGA_USERNAME=from-the-file\nBGA_PASSWORD=synthetic-pw\n'));
    expect(process.env.BGA_USERNAME).toBe('from-the-host');
  });

  it('no .env: nothing happens', async () => {
    for (const k of KEYS) delete process.env[k];
    await expect(loadLocalEnv(clone())).resolves.toBe(false);
    expect(process.env.BGA_USERNAME).toBeUndefined();
  });
});
