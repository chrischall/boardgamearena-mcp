import { describe, expect, it } from 'vitest';
import { WriteOutcomeUnknownError } from '@chrischall/mcp-utils';
import {
  BgaApiError,
  BgaSessionError,
  extractRequestToken,
  extractUserId,
  newLockId,
  phpAssoc,
  SESSION_PAGE,
  withQuery,
} from '../src/client.js';
import { ORIGIN, SIGNED_IN_PAGE, SIGNED_OUT_PAGE, TOKEN, USER_ID, makeClient, ok } from './helpers.js';

const TABLES = '/tablemanager/tablemanager/tableinfos.html';

describe('extractRequestToken', () => {
  it('reads the token from the inline config, quoted key or not', () => {
    expect(extractRequestToken(SIGNED_IN_PAGE)).toBe(TOKEN);
    expect(extractRequestToken(`x = {"requestToken":"Abc123"}`)).toBe('Abc123');
    expect(extractRequestToken(`requestToken: "Zz9"`)).toBe('Zz9');
  });

  it('is undefined on a signed-out page', () => {
    expect(extractRequestToken(SIGNED_OUT_PAGE)).toBeUndefined();
    expect(extractRequestToken('')).toBeUndefined();
  });
});

describe('extractUserId', () => {
  it('reads the numeric user id', () => {
    expect(extractUserId(SIGNED_IN_PAGE)).toBe(USER_ID);
    expect(extractUserId(`{"user_id": "42"}`)).toBe('42');
  });

  it('is undefined for an anonymous visitor (BGA gives them a negative id) or a zero id', () => {
    expect(extractUserId(`'user_id': '-1764660000'`)).toBeUndefined();
    expect(extractUserId(`"user_id": -42, other: {"user_id": "7"}`)).toBeUndefined();
    expect(extractUserId(`'user_id': '0'`)).toBeUndefined();
  });

  it('does not mistake current_player_id-like keys or non-digits for it', () => {
    expect(extractUserId(`'other_user_idx': '7'`)).toBeUndefined();
    expect(extractUserId(`'user_id': 'abc'`)).toBeUndefined();
    expect(extractUserId(SIGNED_OUT_PAGE)).toBeUndefined();
  });
});

describe('withQuery', () => {
  it('serializes booleans as true/false and arrays as key[]', () => {
    expect(withQuery('/a.html', { table: 5, continue: false, ok: true, dice: [1, 2] })).toBe(
      '/a.html?table=5&continue=false&ok=true&dice%5B%5D=1&dice%5B%5D=2',
    );
  });

  it('drops undefined, null and empty values and appends to an existing query', () => {
    expect(withQuery('/a.html?x=1', { y: undefined, z: null, w: '', v: 0 })).toBe('/a.html?x=1&v=0');
    expect(withQuery('/a.html')).toBe('/a.html');
    expect(withQuery('/a.html', {})).toBe('/a.html');
  });
});

describe('phpAssoc', () => {
  it('turns PHP\'s empty-array-for-empty-object into {}', () => {
    expect(phpAssoc([])).toEqual({});
  });

  it('turns a sequential PHP array into an index-keyed object', () => {
    expect(phpAssoc(['8'])).toEqual({ '0': '8' });
  });

  it('passes objects through and maps null/undefined/scalars to {}', () => {
    const o = { '12': { id: '12' } };
    expect(phpAssoc(o)).toBe(o);
    expect(phpAssoc(null)).toEqual({});
    expect(phpAssoc(undefined)).toEqual({});
    expect(phpAssoc('x')).toEqual({});
  });
});

describe('newLockId', () => {
  it('is a fresh uuid v4 each call', () => {
    const a = newLockId();
    const b = newLockId();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a).not.toBe(b);
  });
});

describe('BgaClient.bgaGet', () => {
  it('reads the token once from a signed-in page and sends it with every XHR', async () => {
    const { client, transport } = makeClient({ [TABLES]: ok({ tables: {}, tableorder: [] }) });
    await Promise.all([
      client.bgaGet(TABLES, { playersfilter: USER_ID, status: 'play' }),
      client.bgaGet(TABLES, { playersfilter: USER_ID, status: 'play' }),
    ]);
    await client.bgaGet(TABLES, { status: 'play' });
    expect(transport.calls.filter((c) => c.path === SESSION_PAGE)).toHaveLength(1);
    expect(transport.apiCalls).toHaveLength(3);
    for (const c of transport.apiCalls) {
      expect(c.method).toBe('GET');
      expect(c.headers).toMatchObject({ 'X-Request-Token': TOKEN, 'X-Requested-With': 'XMLHttpRequest' });
    }
    expect(transport.apiCalls[0]!.path).toBe(`${TABLES}?playersfilter=${USER_ID}&status=play`);
  });

  it('returns the envelope data on status 1 (number or string)', async () => {
    const { client } = makeClient({ '/a.html': ok({ x: 1 }), '/b.html': { status: '1', data: { y: 2 } } });
    expect(await client.bgaGet('/a.html')).toEqual({ x: 1 });
    expect(await client.bgaGet('b.html')).toEqual({ y: 2 });
  });

  it('normalizes data.tables when BGA sends [] for "no tables"', async () => {
    const { client } = makeClient({ [TABLES]: ok({ tables: [], tableorder: [] }) });
    expect(await client.bgaGet(TABLES, { status: 'play' })).toEqual({ tables: {}, tableorder: [] });
  });

  it('surfaces a failure envelope\'s error text as a BgaApiError', async () => {
    const { client, transport } = makeClient({
      '/table/table/tableinfos.html': { status: '0', error: 'This table does not exist', code: 100 },
    });
    const err = await client.bgaGet('/table/table/tableinfos.html', { id: 9 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BgaApiError);
    expect((err as Error).message).toContain('This table does not exist');
    // Not auth-looking: no token re-read, no retry.
    expect(transport.calls.filter((c) => c.path === SESSION_PAGE)).toHaveLength(1);
    expect(transport.apiCalls).toHaveLength(1);
  });

  it('a signed-out browser is a session error, and no XHR is sent', async () => {
    const { client, transport } = makeClient({ [SESSION_PAGE]: SIGNED_OUT_PAGE });
    const err = await client.bgaGet(TABLES, { status: 'play' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BgaSessionError);
    expect(err).toMatchObject({ kind: 'session_expired' });
    expect((err as { hint?: string }).hint).toContain(ORIGIN);
    expect(transport.apiCalls).toHaveLength(0);
  });

  it('re-reads the token once and retries once on an auth-looking failure', async () => {
    let n = 0;
    const { client, transport } = makeClient({
      '/a.html': () => (++n === 1 ? { status: 403, body: '' } : ok({ fine: true })),
    });
    expect(await client.bgaGet('/a.html')).toEqual({ fine: true });
    expect(transport.calls.filter((c) => c.path === SESSION_PAGE)).toHaveLength(2);
    expect(transport.apiCalls).toHaveLength(2);
  });

  it('treats an HTML answer to an XHR and a token-complaint envelope as auth-looking too', async () => {
    let n = 0;
    const { client } = makeClient({
      '/a.html': () => (++n === 1 ? { status: 200, body: '<!DOCTYPE html><html>login</html>' } : ok(1)),
      '/b.html': () => (++n === 3 ? { status: '0', error: 'Invalid request token' } : ok(2)),
    });
    expect(await client.bgaGet('/a.html')).toBe(1);
    expect(await client.bgaGet('/b.html')).toBe(2);
  });

  it('a second auth-looking failure while the browser is still signed in is an API error, not a sign-in error', async () => {
    // Live 2026-12-01: notificationHistory for a just-finished table answers an
    // HTML page even with a fresh token — the browser is signed in, the endpoint
    // just has nothing to serve.
    const { client, transport } = makeClient({ '/a.html': { status: 200, body: '<!DOCTYPE html><html>x</html>' } });
    const err = await client.bgaGet('/a.html').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BgaApiError);
    expect(err).not.toBeInstanceOf(BgaSessionError);
    expect((err as Error).message).toMatch(/signed in/i);
    expect((err as Error).message).not.toMatch(/^Not signed in/);
    expect(transport.apiCalls).toHaveLength(2);
  });

  it('an auth-looking failure where the re-read finds the browser signed out is a session error', async () => {
    let page = 0;
    const { client, transport } = makeClient({
      '/gameinprogress': () => (++page === 1 ? { status: 200, body: SIGNED_IN_PAGE } : { status: 200, body: SIGNED_OUT_PAGE }),
      '/a.html': { status: 401, body: '' },
    });
    const err = await client.bgaGet('/a.html').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BgaSessionError);
    expect(transport.apiCalls).toHaveLength(1);
  });

  it('a 5xx is an API error with its status, not retried', async () => {
    const { client, transport } = makeClient({ '/a.html': { status: 502, body: 'bad gateway' } });
    const err = await client.bgaGet('/a.html').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BgaApiError);
    expect(err).toMatchObject({ status: 502, kind: 'http' });
    expect(transport.apiCalls).toHaveLength(1);
  });

  it('a token page that errors is an API error, not a sign-in problem', async () => {
    const { client } = makeClient({ [SESSION_PAGE]: { status: 503, body: 'maintenance' } });
    const err = await client.bgaGet('/a.html').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BgaApiError);
    expect(err).toMatchObject({ status: 503 });
  });

  it('refuses absolute URLs and protocol-relative paths', async () => {
    const { client, transport } = makeClient();
    await expect(client.bgaGet('https://example.com/x')).rejects.toThrow(/relative/);
    await expect(client.bgaGet('//example.com/x')).rejects.toThrow(/relative/);
    expect(transport.calls).toHaveLength(0);
  });
});

describe('BgaClient read transport failures', () => {
  it('a dropped connection on a read names the host and the cause instead of a bare "fetch failed"', async () => {
    const reset = new TypeError('fetch failed', { cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) });
    const { client } = makeClient({
      [TABLES]: () => {
        throw reset;
      },
    });
    const err = await client.bgaGet(TABLES).catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(WriteOutcomeUnknownError);
    expect(String((err as Error).message)).toContain('boardgamearena.com');
    expect(String((err as Error).message)).toContain('ECONNRESET');
  });

  it('a body cut off on a read names the host and says the connection closed', async () => {
    const { client } = makeClient({
      [TABLES]: () => {
        throw new TypeError('terminated');
      },
    });
    const err = await client.bgaGet(TABLES).catch((e: unknown) => e);
    expect(String((err as Error).message)).toContain('boardgamearena.com');
    expect(String((err as Error).message)).toContain('terminated');
  });
});

describe('BgaClient.bgaAction (a game move)', () => {
  const ACT = '/1/cantstop/cantstop/actContinueChoice.html';

  it('sends a GET with the token headers and returns the envelope data', async () => {
    const { client, transport } = makeClient({ [ACT]: ok({ done: 1 }) });
    await expect(client.bgaAction(ACT, { continue: true, table: 5 })).resolves.toEqual({ done: 1 });
    expect(transport.apiCalls).toEqual([
      {
        path: `${ACT}?continue=true&table=5`,
        method: 'GET',
        headers: { 'X-Request-Token': TOKEN, 'X-Requested-With': 'XMLHttpRequest' },
      },
    ]);
  });

  it('a refusal envelope is a plain error (nothing happened), not an unknown outcome', async () => {
    const { client } = makeClient({ [ACT]: { status: '0', error: 'This move is not possible' } });
    const err = await client.bgaAction(ACT, {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BgaApiError);
    expect(err).not.toBeInstanceOf(WriteOutcomeUnknownError);
    expect(String((err as Error).message)).toContain('This move is not possible');
  });

  it('a 5xx after the move was sent is an UNKNOWN outcome, never retried', async () => {
    const { client, transport } = makeClient({ [ACT]: { status: 502, body: 'bad gateway' } });
    const err = await client.bgaAction(ACT, {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WriteOutcomeUnknownError);
    expect(transport.apiCalls).toHaveLength(1);
  });

  const throwing = (e: unknown) =>
    makeClient({
      [ACT]: () => {
        throw e;
      },
    });

  it('a transport timeout after sending is an UNKNOWN outcome', async () => {
    const timeout = Object.assign(new Error('bridge timed out'), { name: 'FetchproxyTimeoutError' });
    const { client, transport } = throwing(timeout);
    const err = await client.bgaAction(ACT, {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WriteOutcomeUnknownError);
    expect(transport.apiCalls).toHaveLength(1);
  });

  it('a connection dropped after sending (undici "fetch failed" ECONNRESET) is an UNKNOWN outcome, sent once', async () => {
    const reset = new TypeError('fetch failed', { cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) });
    const { client, transport } = throwing(reset);
    const err = await client.bgaAction(ACT, {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WriteOutcomeUnknownError);
    expect((err as WriteOutcomeUnknownError).cause).toBe(reset);
    expect(transport.apiCalls).toHaveLength(1);
  });

  it('a body cut off while reading the answer (undici "terminated") is an UNKNOWN outcome', async () => {
    const { client, transport } = throwing(new TypeError('terminated'));
    const err = await client.bgaAction(ACT, {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WriteOutcomeUnknownError);
    expect(transport.apiCalls).toHaveLength(1);
  });

  it('a failure provably before sending (DNS, refused, certificate, bridge down) stays a plain error', async () => {
    const before = [
      new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND boardgamearena.com'), { code: 'ENOTFOUND' }) }),
      new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) }),
      new TypeError('fetch failed', { cause: Object.assign(new Error('self-signed'), { code: 'SELF_SIGNED_CERT_IN_CHAIN' }) }),
    ];
    for (const e of before) {
      const { client, transport } = throwing(e);
      const err = await client.bgaAction(ACT, {}).catch((x: unknown) => x);
      expect(err).not.toBeInstanceOf(WriteOutcomeUnknownError);
      expect(String((err as Error).message)).toContain('boardgamearena.com');
      expect(transport.apiCalls).toHaveLength(1);
    }
    const down = Object.assign(new Error('bridge not paired'), { name: 'FetchproxyBridgeDownError' });
    await expect(throwing(down).client.bgaAction(ACT, {})).rejects.toBe(down);
  });

  it('any other transport failure on a move is an UNKNOWN outcome', async () => {
    const err = await throwing(new Error('something odd')).client.bgaAction(ACT, {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WriteOutcomeUnknownError);
  });

  it('a game refusal that mentions tokens is not a stale request token: sent once, BGA\'s text shown', async () => {
    const { client, transport } = makeClient({ [ACT]: { status: '0', error: 'You do not have enough tokens to do this' } });
    const err = await client.bgaAction(ACT, {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BgaApiError);
    expect(String((err as Error).message)).toContain('You do not have enough tokens to do this');
    expect(String((err as Error).message)).not.toMatch(/request token/);
    expect(transport.apiCalls).toHaveLength(1);
    expect(transport.calls.filter((c) => c.path === SESSION_PAGE)).toHaveLength(1);
  });

  it('BGA\'s stale-token code (806) is retried once even when the text does not say "token"', async () => {
    let n = 0;
    const { client, transport } = makeClient({
      [ACT]: () => (++n === 1 ? { status: '0', code: 806, error: 'Please reload the page' } : ok({ done: 1 })),
    });
    await expect(client.bgaAction(ACT, {})).resolves.toEqual({ done: 1 });
    expect(transport.apiCalls).toHaveLength(2);
  });

  it('a stale token (refused before acting) is re-read and the move retried once', async () => {
    let n = 0;
    const { client, transport } = makeClient({
      [ACT]: () => (++n === 1 ? { status: '0', error: 'Invalid request token' } : ok({ done: 1 })),
    });
    await expect(client.bgaAction(ACT, {})).resolves.toEqual({ done: 1 });
    expect(transport.apiCalls).toHaveLength(2);
  });
});

describe('BgaClient session', () => {
  it('userId() reads the signed-in user from the same page as the token', async () => {
    const { client, transport } = makeClient();
    expect(await client.userId()).toBe(USER_ID);
    expect(await client.userId()).toBe(USER_ID);
    expect(transport.calls).toHaveLength(1);
  });

  it('userId() on a page without a user id is a session error', async () => {
    const { client } = makeClient({ [SESSION_PAGE]: `requestToken: '${TOKEN}'` });
    await expect(client.userId()).rejects.toBeInstanceOf(BgaSessionError);
  });

  it('an anonymous page (a token, a negative user_id) is signed out for every call, not just userId()', async () => {
    const anon = `<script>var bgaConfig = { requestToken: 'AnonTok0000000', 'user_id': '-1764660000' };</script>`;
    const { client, transport } = makeClient({ [SESSION_PAGE]: anon, [TABLES]: ok({ id: 1 }) });
    const err = await client.bgaGet(TABLES).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BgaSessionError);
    expect(String((err as Error).message)).toContain('no signed-in user on the page');
    await expect(client.refreshSession()).rejects.toBeInstanceOf(BgaSessionError);
    expect(transport.apiCalls).toHaveLength(0);
  });

  it('refreshSession() always re-reads the page and never returns the token', async () => {
    const { client, transport } = makeClient();
    await client.userId();
    const out = await client.refreshSession();
    expect(out).not.toContain(TOKEN);
    expect(out).toContain(USER_ID);
    expect(transport.calls.filter((c) => c.path === SESSION_PAGE)).toHaveLength(2);
  });
});
