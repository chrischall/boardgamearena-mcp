import { afterEach, describe, expect, it } from 'vitest';
import { createTestHarness } from '@chrischall/mcp-utils/test';
import { BgaClient, BgaSessionError, SESSION_PAGE } from '../src/client.js';
import type { BgaTransport, FetchInit, FetchResult } from '../src/transport.js';
import { BgaLoginError } from '../src/transport-direct.js';
import { registerHealthcheckTools } from '../src/tools/healthcheck.js';
import { SIGNED_IN_PAGE, USER_ID } from './helpers.js';

/** An anonymous visitor's page: BGA still embeds a request token, with a negative visitor id. */
const ANON_PAGE = `<script>var bgaConfig = { requestToken: 'AnonTok0123456', 'user_id': '-676364803' };</script>`;

/** A transport that signs itself in (like DirectTransport): no bridge probe, a reauthenticate hook. */
class SelfSigningTransport implements BgaTransport {
  readonly kind = 'direct' as const;
  calls: string[] = [];
  reauths = 0;
  constructor(
    private pages: string[],
    private loginError?: Error,
  ) {}
  async start(): Promise<void> {}
  async close(): Promise<void> {}
  async reauthenticate(): Promise<void> {
    this.reauths++;
    if (this.loginError) throw this.loginError;
  }
  async fetch(init: FetchInit): Promise<FetchResult> {
    this.calls.push(init.path);
    if (this.loginError) throw this.loginError;
    const body = this.pages.length > 1 ? this.pages.shift()! : this.pages[0]!;
    return { status: 200, body, url: `https://en.boardgamearena.com${init.path}` };
  }
}

describe('BgaClient over a self-signing transport', () => {
  it('a page with no signed-in user signs in again once, then reads the session', async () => {
    const t = new SelfSigningTransport([ANON_PAGE, SIGNED_IN_PAGE]);
    const client = new BgaClient({ transport: t });
    await expect(client.userId()).resolves.toBe(USER_ID);
    expect(t.reauths).toBe(1);
    expect(t.calls).toEqual([SESSION_PAGE, SESSION_PAGE]);
  });

  it('still signed out after signing in again: a session error about the account, not the browser', async () => {
    const t = new SelfSigningTransport([ANON_PAGE]);
    const err = await new BgaClient({ transport: t }).userId().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BgaSessionError);
    expect((err as BgaSessionError).hint).toContain('BGA_USERNAME');
    expect((err as BgaSessionError).hint).not.toMatch(/ContextMint|browser/);
    expect(t.reauths).toBe(1);
  });
});

describe('bga_healthcheck in direct mode', () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });
  const call = async (t: BgaTransport) => {
    const client = new BgaClient({ transport: t });
    const harness = await createTestHarness((s) => registerHealthcheckTools(s, client));
    close = () => harness.close();
    return JSON.stringify(await harness.client.callTool({ name: 'bga_healthcheck', arguments: {} }));
  };

  it('reports a direct sign-in as healthy, naming the mode and never a bridge', async () => {
    const text = await call(new SelfSigningTransport([SIGNED_IN_PAGE]));
    expect(text).toContain('\\"ok\\": true');
    expect(text).toContain('direct');
    expect(text).not.toMatch(/ContextMint|pair/i);
  });

  it('a rejected password is reported as credential_rejected with the variables to fix', async () => {
    const text = await call(
      new SelfSigningTransport([SIGNED_IN_PAGE], new BgaLoginError('Board Game Arena rejected the username or password.', 'credential_rejected')),
    );
    expect(text).toContain('credential_rejected');
    expect(text).toContain('BGA_PASSWORD');
  });
});
