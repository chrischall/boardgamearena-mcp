import type { McpServer } from '@modelcontextprotocol/server';
import { registerBridgeHealthcheckTool } from '@chrischall/mcp-utils/fetchproxy';
import { BgaSessionError, SESSION_PAGE, type BgaClient } from '../client.js';

/**
 * `bga_healthcheck` — one call that says which hop is broken: the fetchproxy
 * bridge, the ContextMint Bridge extension, or the boardgamearena.com sign-in.
 * Every request rides the bridge, so this is the bridge healthcheck; the probe
 * re-reads the session page through the real client path (request token and
 * user id), and never returns the token.
 */
export const PROBE_PATH = SESSION_PAGE;

/** Name the BGA-specific failure; anything else is the bridge's to classify. */
export function classifyBgaError(err: unknown): { kind: string; hint: string } | undefined {
  if (err instanceof BgaSessionError) return { kind: 'session_expired', hint: err.hint ?? err.message };
  return undefined;
}

export function registerHealthcheckTools(server: McpServer, client: BgaClient): void {
  registerBridgeHealthcheckTool({
    server,
    prefix: 'bga',
    probePath: PROBE_PATH,
    hostLabel: 'boardgamearena.com',
    transport: {
      runProbe: (fetchFn, path) => client.runProbe(fetchFn, path),
      status: () => client.bridgeStatus(),
    },
    probeFn: () => client.refreshSession(),
    classifyThrown: classifyBgaError,
  });
}
