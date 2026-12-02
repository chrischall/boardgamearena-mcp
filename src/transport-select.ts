// Which transport the server uses. Direct sign-in is the default: with
// BGA_USERNAME and BGA_PASSWORD both set, this process signs in to Board Game
// Arena itself. Without them it falls back to the browser bridge.

import type { DirectCredentials } from './transport-direct.js';

type Env = Record<string, string | undefined>;

/** A usable value: set, non-blank, and not an .mcpb install's unfilled `${user_config.…}` placeholder. */
function value(raw: string | undefined): string | undefined {
  const v = raw?.trim();
  if (!v || /^\$\{user_config\.[^}]*\}$/.test(v)) return undefined;
  return v;
}

/**
 * The BGA sign-in from the environment, or undefined to use the bridge. Only one
 * of the two set is a mistake worth saying out loud (naming the missing variable,
 * never a value), and still falls back to the bridge.
 */
export function readCredentials(
  env: Env = process.env,
  warn: (message: string) => void = (m) => console.error(m),
): DirectCredentials | undefined {
  const username = value(env.BGA_USERNAME);
  // A password is used as given: surrounding spaces may be part of it.
  const password = value(env.BGA_PASSWORD) === undefined ? undefined : env.BGA_PASSWORD;
  if (username && password) return { username, password };
  if (username || password) {
    const missing = username ? 'BGA_PASSWORD' : 'BGA_USERNAME';
    warn(`[boardgamearena-mcp] ${missing} is not set, so the direct sign-in is off; using the browser bridge instead.`);
  }
  return undefined;
}
