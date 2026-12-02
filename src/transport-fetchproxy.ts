// Adapter that lets @fetchproxy/server satisfy BgaTransport.
//
// The verb surface (fetch / runProbe / status / start / close) is the shared
// `createFetchproxyTransport` from @chrischall/mcp-utils/fetchproxy. BGA is
// served from the apex (https://boardgamearena.com/...), so there is no
// default subdomain, and the pairing asks for `fetch` on that one domain only:
// no cookie or storage scopes, because the session never leaves the browser.

import {
  createFetchproxyTransport,
  type FetchproxyTransport as FetchproxyVerbTransport,
} from '@chrischall/mcp-utils/fetchproxy';
import type { BridgeTransport, BridgeProbeResult, BridgeStatus, FetchInit, FetchResult } from './transport.js';

/** The fleet's shared fetchproxy concentrator port (ContextMint Bridge dials it). */
export const DEFAULT_PORT = 37_149;

/** The one domain the pairing covers. Keep it unchanged: a different set re-prompts every paired user. */
export const BGA_DOMAIN = 'boardgamearena.com';

export interface FetchproxyTransportOptions {
  port?: number;
  version: string;
  /** Per-request timeout in ms. Omit for the server's default. */
  fetchTimeoutMs?: number;
}

export class FetchproxyTransport implements BridgeTransport {
  readonly kind = 'bridge' as const;
  private readonly inner: FetchproxyVerbTransport;

  constructor(opts: FetchproxyTransportOptions) {
    this.inner = createFetchproxyTransport<FetchproxyVerbTransport>({
      port: opts.port ?? DEFAULT_PORT,
      serverName: 'boardgamearena-mcp',
      version: opts.version,
      logListening: true,
      domains: [BGA_DOMAIN],
      capabilities: ['fetch'],
      ...(opts.fetchTimeoutMs !== undefined ? { fetchTimeoutMs: opts.fetchTimeoutMs } : {}),
    });
  }

  async start(): Promise<void> {
    await this.inner.start();
  }

  async close(): Promise<void> {
    await this.inner.close();
  }

  status(): BridgeStatus {
    return this.inner.status();
  }

  async fetch(init: FetchInit): Promise<FetchResult> {
    const res = await this.inner.fetch({
      method: init.method,
      path: init.path,
      ...(init.headers !== undefined ? { headers: init.headers } : {}),
      ...(init.body !== undefined ? { body: init.body } : {}),
    });
    return { status: res.status, body: res.body, url: res.url };
  }

  async runProbe(fetchFn: (path: string) => Promise<unknown>, probePath: string): Promise<BridgeProbeResult> {
    return this.inner.runProbe(fetchFn, probePath);
  }
}
