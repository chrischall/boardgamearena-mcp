// How BgaClient reaches Board Game Arena. Two implementations:
//
// - src/transport-direct.ts (the default when BGA_USERNAME / BGA_PASSWORD are
//   set): this process signs in with the password and keeps the session cookies.
// - src/transport-fetchproxy.ts (the fallback): every request rides the user's
//   signed-in boardgamearena.com tab through the ContextMint Bridge extension.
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
  /** Which kind of transport this is: the healthcheck and error hints differ. */
  readonly kind?: 'direct' | 'bridge';
  /** Prepare the transport (the bridge loads its identity). Idempotent; does not bind or dial. */
  start(): Promise<void>;
  /** Tear the transport down. Idempotent. */
  close(): Promise<void>;
  /** Round-trip one request. Resolves for any status. */
  fetch(init: FetchInit): Promise<FetchResult>;
  /**
   * Sign in again after the session was lost. Only a transport that holds the
   * credentials has it; through the bridge the user signs in in their browser.
   */
  reauthenticate?(): Promise<void>;
}

/** The browser bridge: a transport that also reports bridge health. */
export interface BridgeTransport extends BgaTransport {
  /** Run one healthcheck probe through `fetchFn` and project bridge health. */
  runProbe(fetchFn: (path: string) => Promise<unknown>, probePath: string): Promise<BridgeProbeResult>;
  /** Diagnostic snapshot of the bridge. */
  status(): BridgeStatus;
}

export function isBridgeTransport(t: BgaTransport): t is BridgeTransport {
  const b = t as Partial<BridgeTransport>;
  return t.kind !== 'direct' && typeof b.runProbe === 'function' && typeof b.status === 'function';
}
