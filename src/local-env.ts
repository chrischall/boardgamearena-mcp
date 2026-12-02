// Running from a clone: read a `.env` in the repo root (beside dist/), so
// BGA_USERNAME / BGA_PASSWORD (or any other BGA_* knob) can live in a local,
// git-ignored file instead of the MCP client's config. Real environment
// variables always win. In an installed package (.mcpb / npx) dotenv is not
// present, so this is a silent no-op and the host's env is used as before.
import { loadDotenvSafely } from '@chrischall/mcp-utils';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Load `<entry dir>/../.env`. True when a file was read. */
export async function loadLocalEnv(entryUrl: string): Promise<boolean> {
  try {
    return await loadDotenvSafely({ path: join(dirname(fileURLToPath(entryUrl)), '..', '.env'), override: false });
  } catch {
    // Not a file: URL (a non-Node runtime): there is no .env to read.
    return false;
  }
}
