// Transport-agnostic interface for the bridge that relays Board Game Arena
// requests through the user's real, signed-in browser session.
//
// The BGA session (cookies + the per-page request token) lives in the browser,
// so every request rides the user's signed-in boardgamearena.com tab. The
// default implementation in src/transport-fetchproxy.ts wraps
// @fetchproxy/server and the ContextMint Bridge browser extension.
//
// BgaClient (src/client.ts) accepts any BgaTransport. Error mapping (sign-in
// detection, the request-token handshake, the JSON envelope) lives on the
// client — an implementation only round-trips a request.

export interface FetchInit {
  /** Path-and-query relative to https://boardgamearena.com, e.g. `/gameinprogress`. */
  path: string;
  method: 'GET' | 'POST';
  headers?: Record<string, string>;
  /** Serialized request body. */
  body?: string;
}

export interface FetchResult {
  status: number;
  /** Response body as a string. Empty string for 204. */
  body: string;
  /** Final URL after redirects. */
  url: string;
}

export type BridgeStatus = import('@chrischall/mcp-utils/fetchproxy').BridgeHealth;
export type BridgeProbeResult = import('@chrischall/mcp-utils/fetchproxy').BridgeProbeResult;

export interface BgaTransport {
  /** Load the bridge identity. Idempotent; does not bind or dial. */
  start(): Promise<void>;
  /** Tear the transport down. Idempotent. */
  close(): Promise<void>;
  /** Round-trip one request through the bridge. Resolves for any status. */
  fetch(init: FetchInit): Promise<FetchResult>;
  /** Run one healthcheck probe through `fetchFn` and project bridge health. */
  runProbe(fetchFn: (path: string) => Promise<unknown>, probePath: string): Promise<BridgeProbeResult>;
  /** Diagnostic snapshot of the bridge. */
  status(): BridgeStatus;
}
