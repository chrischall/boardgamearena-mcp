import { describe, expect, it } from 'vitest';
import { ResponseTooLargeError, isTimeoutError } from '@chrischall/mcp-utils';
import { BgaLoginError, DIRECT_ORIGIN, DirectTransport, LOGIN_PATH, type HttpFetch } from '../src/transport-direct.js';

/** Synthetic values only. */
const USER = 'player.one';
const PASS = 'not-a-real-password';
const ANON_TOKEN = 'AnonTok0123456';
const SIGNED_TOKEN = 'SynthTok0123456';
const anonPage = (token = ANON_TOKEN) =>
  `<script>var bgaConfig = { requestToken: '${token}', 'user_id': '-676364803' };</script>`;
const signedInPage = `<script>var bgaConfig = { requestToken: '${SIGNED_TOKEN}', 'user_id': '1000001' };</script>`;
const EN = 'https://en.boardgamearena.com';

interface Seen {
  method: string;
  url: string;
  cookie: string | undefined;
  headers: Record<string, string>;
  body: string | undefined;
}

type Route = (req: Seen) => Response;

/** A scripted network. Routes are keyed `METHOD url-without-query`; every request is recorded. */
function fakeNet(routes: Record<string, Route | Route[]>) {
  const seen: Seen[] = [];
  const fetchFn: HttpFetch = async (url, init) => {
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    const req: Seen = {
      method: init.method ?? 'GET',
      url,
      cookie: headers.cookie,
      headers,
      body: typeof init.body === 'string' ? init.body : init.body ? String(init.body) : undefined,
    };
    seen.push(req);
    const key = `${req.method} ${url.split('?')[0]}`;
    const r = routes[key];
    const handler = Array.isArray(r) ? r.shift() : r;
    if (!handler) throw new Error(`unexpected request ${key}`);
    return handler(req);
  };
  return { seen, fetchFn };
}

const html = (body: string, cookies: string[] = []) => {
  const h = new Headers({ 'content-type': 'text/html' });
  for (const c of cookies) h.append('set-cookie', c);
  return new Response(body, { status: 200, headers: h });
};
const json = (body: unknown, cookies: string[] = []) => {
  const h = new Headers({ 'content-type': 'application/json' });
  for (const c of cookies) h.append('set-cookie', c);
  return new Response(JSON.stringify(body), { status: 200, headers: h });
};
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });

const make = (fetchFn: HttpFetch, now?: () => number) =>
  new DirectTransport({ credentials: { username: USER, password: PASS }, version: '0.0.0-test', fetchFn, ...(now ? { now } : {}) });

describe('DirectTransport sign-in', () => {
  it('signs in with the password before the first request, then sends the session cookie', async () => {
    const net = fakeNet({
      [`GET ${DIRECT_ORIGIN}/account`]: () => redirect(`${EN}/account`),
      [`GET ${EN}/account`]: () => html(anonPage(), ['PHPSESSID=anon1; path=/; secure; HttpOnly']),
      [`POST ${EN}${LOGIN_PATH}`]: () =>
        json({ status: 1, data: { success: true, user_id: '1000001' } }, ['PHPSESSID=signed2; path=/; secure; HttpOnly']),
      [`GET ${EN}/gameinprogress`]: () => html(signedInPage),
    });
    const t = make(net.fetchFn);
    const res = await t.fetch({ path: '/gameinprogress', method: 'GET' });

    expect(res).toMatchObject({ status: 200, body: signedInPage, url: `${EN}/gameinprogress` });
    const post = net.seen.find((s) => s.method === 'POST')!;
    expect(Object.fromEntries(new URLSearchParams(post.body))).toEqual({
      username: USER,
      password: PASS,
      remember_me: 'true',
      request_token: ANON_TOKEN,
    });
    expect(post.headers['x-request-token']).toBe(ANON_TOKEN);
    expect(post.headers['content-type']).toContain('application/x-www-form-urlencoded');
    expect(post.cookie).toBe('PHPSESSID=anon1');
    // The signed-in cookie replaced the anonymous one, and the request went to the host BGA settled on.
    expect(net.seen.at(-1)).toMatchObject({ url: `${EN}/gameinprogress`, cookie: 'PHPSESSID=signed2' });
    // No request carries a browser-like or personal User-Agent.
    expect(net.seen.every((s) => s.headers['user-agent'] === 'boardgamearena-mcp/0.0.0-test')).toBe(true);
  });

  it('signs in only once for many requests made at the same time', async () => {
    const net = fakeNet({
      [`GET ${DIRECT_ORIGIN}/account`]: () => html(anonPage(), ['PHPSESSID=anon1']),
      [`POST ${DIRECT_ORIGIN}${LOGIN_PATH}`]: () => json({ status: 1, data: { success: true } }, ['PHPSESSID=s2']),
      [`GET ${DIRECT_ORIGIN}/a`]: () => html('a'),
      [`GET ${DIRECT_ORIGIN}/b`]: () => html('b'),
    });
    const t = make(net.fetchFn);
    await Promise.all([t.fetch({ path: '/a', method: 'GET' }), t.fetch({ path: '/b', method: 'GET' })]);
    expect(net.seen.filter((s) => s.method === 'POST')).toHaveLength(1);
  });

  it('skips the password when the cookies already carry a signed-in session', async () => {
    const net = fakeNet({
      [`GET ${DIRECT_ORIGIN}/account`]: () => html(signedInPage),
      [`GET ${DIRECT_ORIGIN}/gameinprogress`]: () => html(signedInPage),
    });
    await make(net.fetchFn).fetch({ path: '/gameinprogress', method: 'GET' });
    expect(net.seen.some((s) => s.method === 'POST')).toBe(false);
  });

  it('a wrong password stops: the error never echoes it, and no further attempt is made', async () => {
    const net = fakeNet({
      [`GET ${DIRECT_ORIGIN}/account`]: () => html(anonPage()),
      [`POST ${DIRECT_ORIGIN}${LOGIN_PATH}`]: () => json({ status: 1, data: { success: false, failed: true } }),
    });
    const t = make(net.fetchFn);
    const err = await t.fetch({ path: '/gameinprogress', method: 'GET' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BgaLoginError);
    expect((err as BgaLoginError).kind).toBe('credential_rejected');
    expect((err as Error).message).toMatch(/username or password/);
    expect(JSON.stringify({ m: (err as Error).message, h: (err as BgaLoginError).hint })).not.toContain(PASS);

    const before = net.seen.length;
    await expect(t.fetch({ path: '/gameinprogress', method: 'GET' })).rejects.toBeInstanceOf(BgaLoginError);
    await expect(t.reauthenticate()).rejects.toBeInstanceOf(BgaLoginError);
    expect(net.seen.length).toBe(before);
  });

  it('a lockout names when it ends, and no attempt is made before then', async () => {
    let now = 1_800_000_000_000;
    const until = now / 1000 + 600;
    const net = fakeNet({
      [`GET ${DIRECT_ORIGIN}/account`]: [() => html(anonPage()), () => html(anonPage())],
      [`POST ${DIRECT_ORIGIN}${LOGIN_PATH}`]: [
        () => json({ status: 1, data: { success: false, wait_until: until } }),
        () => json({ status: 1, data: { success: true } }),
      ],
      [`GET ${DIRECT_ORIGIN}/x`]: () => html('x'),
    });
    const t = make(net.fetchFn, () => now);
    const err = (await t.fetch({ path: '/x', method: 'GET' }).catch((e: unknown) => e)) as BgaLoginError;
    expect(err).toBeInstanceOf(BgaLoginError);
    expect(err.message).toContain(new Date(until * 1000).toISOString());

    const before = net.seen.length;
    await expect(t.fetch({ path: '/x', method: 'GET' })).rejects.toBeInstanceOf(BgaLoginError);
    expect(net.seen.length).toBe(before);

    now = (until + 1) * 1000;
    await expect(t.fetch({ path: '/x', method: 'GET' })).resolves.toMatchObject({ body: 'x' });
  });

  it('refreshes a stale request token once when the sign-in post is refused as CSRF (code 806)', async () => {
    const net = fakeNet({
      [`GET ${DIRECT_ORIGIN}/account`]: [() => html(anonPage('OldTok')), () => html(anonPage('NewTok'))],
      [`POST ${DIRECT_ORIGIN}${LOGIN_PATH}`]: [
        () => json({ status: 0, code: 806, error: 'Invalid request token' }),
        () => json({ status: 1, data: { success: true } }),
      ],
      [`GET ${DIRECT_ORIGIN}/x`]: () => html('x'),
    });
    await make(net.fetchFn).fetch({ path: '/x', method: 'GET' });
    const posts = net.seen.filter((s) => s.method === 'POST');
    expect(posts.map((p) => p.headers['x-request-token'])).toEqual(['OldTok', 'NewTok']);
  });

  it('reauthenticate() signs in again', async () => {
    const net = fakeNet({
      [`GET ${DIRECT_ORIGIN}/account`]: [() => html(anonPage()), () => html(anonPage())],
      [`POST ${DIRECT_ORIGIN}${LOGIN_PATH}`]: [
        () => json({ status: 1, data: { success: true } }),
        () => json({ status: 1, data: { success: true } }),
      ],
      [`GET ${DIRECT_ORIGIN}/x`]: () => html('x'),
    });
    const t = make(net.fetchFn);
    await t.fetch({ path: '/x', method: 'GET' });
    await t.reauthenticate();
    expect(net.seen.filter((s) => s.method === 'POST')).toHaveLength(2);
  });
});

describe('DirectTransport requests', () => {
  const signedIn = (extra: Record<string, Route | Route[]>) =>
    fakeNet({
      [`GET ${DIRECT_ORIGIN}/account`]: () => html(signedInPage),
      ...extra,
    });

  it('passes the request headers through and answers any status', async () => {
    const net = signedIn({ [`GET ${DIRECT_ORIGIN}/t/x.html`]: () => new Response('{}', { status: 403 }) });
    const res = await make(net.fetchFn).fetch({
      path: '/t/x.html?a=1',
      method: 'GET',
      headers: { 'X-Request-Token': SIGNED_TOKEN, 'X-Requested-With': 'XMLHttpRequest' },
    });
    expect(res.status).toBe(403);
    expect(net.seen.at(-1)!.url).toBe(`${DIRECT_ORIGIN}/t/x.html?a=1`);
    expect(net.seen.at(-1)!.headers['x-request-token']).toBe(SIGNED_TOKEN);
  });

  it('refuses a redirect off boardgamearena.com', async () => {
    const net = signedIn({ [`GET ${DIRECT_ORIGIN}/x`]: () => redirect('https://elsewhere.example/x') });
    await expect(make(net.fetchFn).fetch({ path: '/x', method: 'GET' })).rejects.toThrow(/elsewhere\.example/);
  });

  it('a request that times out is a timeout error (so an action is reported as unknown, not resent)', async () => {
    const net = signedIn({
      [`GET ${DIRECT_ORIGIN}/x`]: () => {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      },
    });
    const err = await make(net.fetchFn).fetch({ path: '/x', method: 'GET' }).catch((e: unknown) => e);
    expect(isTimeoutError(err)).toBe(true);
  });

  it('refuses an answer larger than the body cap, naming BGA and the limit (never buffered whole)', async () => {
    const net = signedIn({ [`GET ${DIRECT_ORIGIN}/big`]: () => html('x'.repeat(2048)) });
    const t = new DirectTransport({
      credentials: { username: USER, password: PASS },
      version: '0.0.0-test',
      fetchFn: net.fetchFn,
      maxBodyBytes: 1024,
    });
    const err = await t.fetch({ path: '/big', method: 'GET' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ResponseTooLargeError);
    expect((err as Error).message).toMatch(/Board Game Arena/);
  });

  it('a stalled body times out too (the timer covers the body read, not just the headers)', async () => {
    const stalled = () =>
      new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('<html>')) }), { status: 200 });
    const net = signedIn({ [`GET ${DIRECT_ORIGIN}/slow`]: stalled });
    const t = new DirectTransport({
      credentials: { username: USER, password: PASS },
      version: '0.0.0-test',
      fetchFn: net.fetchFn,
      timeoutMs: 50,
    });
    const err = await t.fetch({ path: '/slow', method: 'GET' }).catch((e: unknown) => e);
    expect(isTimeoutError(err)).toBe(true);
  });

  it('a cookie the site deletes is no longer sent', async () => {
    const net = signedIn({
      [`GET ${DIRECT_ORIGIN}/a`]: () => html('a', ['k=v; path=/']),
      [`GET ${DIRECT_ORIGIN}/b`]: () => html('b', ['k=deleted; expires=Thu, 01-Jan-1970 00:00:01 GMT; Max-Age=0; path=/']),
      [`GET ${DIRECT_ORIGIN}/c`]: () => html('c'),
    });
    const t = make(net.fetchFn);
    for (const p of ['/a', '/b', '/c']) await t.fetch({ path: p, method: 'GET' });
    expect(net.seen.at(-1)!.cookie ?? '').not.toContain('k=');
  });
});
