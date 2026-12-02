import { afterEach, describe, expect, it } from 'vitest';
import { BgaApiError, BgaSessionError, SESSION_PAGE } from '../src/client.js';
import { classifyBgaError, PROBE_PATH } from '../src/tools/healthcheck.js';
import { SIGNED_OUT_PAGE, TOKEN, harnessFor } from './helpers.js';

describe('classifyBgaError', () => {
  it('names a signed-out browser as session_expired, with the sign-in remedy', () => {
    const out = classifyBgaError(new BgaSessionError('no request token on the page'));
    expect(out?.kind).toBe('session_expired');
    expect(out?.hint).toContain('https://boardgamearena.com');
  });

  it('leaves everything else to the bridge classifier', () => {
    expect(classifyBgaError(new BgaApiError('boom', 500))).toBeUndefined();
    expect(classifyBgaError(new Error('bridge down'))).toBeUndefined();
  });
});

describe('bga_healthcheck', () => {
  let h: Awaited<ReturnType<typeof harnessFor>> | undefined;
  afterEach(async () => {
    await h?.harness.close();
    h = undefined;
  });

  it('probes the signed-in page through the real client path', async () => {
    expect(PROBE_PATH).toBe(SESSION_PAGE);
    h = await harnessFor();
    const res = await h.harness.client.callTool({ name: 'bga_healthcheck', arguments: {} });
    expect(h.transport.calls.map((c) => c.path)).toEqual([SESSION_PAGE]);
    expect(JSON.stringify(res)).not.toContain(TOKEN);
  });

  it('a signed-out browser fails the probe with the sign-in remedy', async () => {
    // The stub's runProbe lets the probe's error escape (the real bridge's
    // runProbe catches it and classifyBgaError, tested above, names it).
    h = await harnessFor({ [SESSION_PAGE]: SIGNED_OUT_PAGE });
    const res = await h.harness.client.callTool({ name: 'bga_healthcheck', arguments: {} });
    const text = JSON.stringify(res);
    expect(text).toContain('Not signed in to Board Game Arena');
    expect(text).toContain('https://boardgamearena.com');
  });

  it('an anonymous page through the bridge (a token, a negative user_id) is signed out, never "signed in as (unknown id)"', async () => {
    const anon = `<script>var bgaConfig = { requestToken: 'AnonTok0000000', 'user_id': '-1764660000' };</script>`;
    h = await harnessFor({ [SESSION_PAGE]: anon });
    expect(h.client.mode).toBe('bridge');
    const res = await h.harness.client.callTool({ name: 'bga_healthcheck', arguments: {} });
    const text = JSON.stringify(res);
    expect(text).toContain('Not signed in to Board Game Arena');
    expect(text).toContain('no signed-in user on the page');
    expect(text).not.toContain('unknown id');
    expect(text).not.toContain('AnonTok0000000');
  });
});
