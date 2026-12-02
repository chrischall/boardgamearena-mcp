// Invariant: every `// x-release-please-version` annotation in src/ holds the
// version in package.json — the drift guard for release-please extra-files.
import { describe, expect, it } from 'vitest';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { versionSyncTest } from '@chrischall/mcp-utils/test';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('version sync', () => {
  it('every `x-release-please-version` annotation matches package.json', () => {
    const mismatches = versionSyncTest({ srcDir: join(ROOT, 'src'), pkgPath: join(ROOT, 'package.json') });
    expect(mismatches, mismatches.join('\n')).toEqual([]);
  });

  it('src/version.ts carries the marker (so the guard has something to check)', async () => {
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(join(ROOT, 'src', 'version.ts'), 'utf8')).toMatch(/x-release-please-version/);
  });
});
