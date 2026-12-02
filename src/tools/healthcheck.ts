import type { McpServer } from '@modelcontextprotocol/server';
import { registerBridgeHealthcheckTool } from '@chrischall/mcp-utils/fetchproxy';
import { registerCredentialHealthcheckTool } from '@chrischall/mcp-utils/healthcheck';
import { BgaSessionError, SESSION_PAGE, type BgaClient } from '../client.js';
import { BgaLoginError } from '../transport-direct.js';

/**
 * `bga_healthcheck` — one call that says which hop is broken. In direct mode
 * (BGA_USERNAME / BGA_PASSWORD set) it checks the sign-in; through the browser
 * bridge it checks the fetchproxy bridge, the ContextMint Bridge extension and
 * the boardgamearena.com sign-in. Either way the probe re-reads the session page
 * through the real client path (request token and user id), and never returns
 * the token or the password.
 */
export const PROBE_PATH = SESSION_PAGE;

/** Name the BGA-specific failure; anything else is the bridge's (or the ladder's) to classify. */
export function classifyBgaError(err: unknown): { kind: string; hint: string } | undefined {
  if (err instanceof BgaLoginError) return { kind: err.kind ?? 'credential_rejected', hint: err.hint ?? err.message };
  if (err instanceof BgaSessionError) return { kind: 'session_expired', hint: err.hint ?? err.message };
  return undefined;
}

export function registerHealthcheckTools(server: McpServer, client: BgaClient): void {
  const bridge = client.bridge();
  if (!bridge) {
    registerCredentialHealthcheckTool({
      server,
      prefix: 'bga',
      hostLabel: 'boardgamearena.com',
      probePath: PROBE_PATH,
      resolveCredential: async () => ({ source: 'env', detail: { mode: 'direct' } }),
      probeFn: () => client.refreshSession(),
      classifyThrown: classifyBgaError,
    });
    return;
  }
  registerBridgeHealthcheckTool({
    server,
    prefix: 'bga',
    probePath: PROBE_PATH,
    hostLabel: 'boardgamearena.com',
    transport: {
      runProbe: (fetchFn, path) => bridge.runProbe(fetchFn, path),
      status: () => bridge.status(),
    },
    probeFn: () => client.refreshSession(),
    classifyThrown: classifyBgaError,
  });
}
