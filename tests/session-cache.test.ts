import { mkdtempSync, readFileSync, rmSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PersistedCookieSession, SyncStatePersistence } from '@chrischall/mcp-utils/session';
import { BgaLoginError, DIRECT_ORIGIN, DirectTransport, LOGIN_PATH, type HttpFetch } from '../src/transport-direct.js';
import { createSessionCache, type StoredJar } from '../src/session-cache.js';

/** Synthetic values only. */
const USER = 'player.one';
const PASS = 'not-a-real-password';
const EN = 'https://en.boardgamearena.com';
const anonPage = `<script>var bgaConfig = { requestToken: 'AnonTok0123456', 'user_id': '-676364803' };</script>`;
const signedInPage = `<script>var bgaConfig = { requestToken: 'SynthTok0123456', 'user_id': '1000001' };</script>`;

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bga-session-'));
  file = join(dir, 'session.json');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const withCookies = (res: Response, cookies: string[]) => {
  for (const c of cookies) res.headers.append('set-cookie', c);
  return res;
};
const html = (body: string, cookies: string[] = []) =>
  withCookies(new Response(body, { status: 200, headers: { 'content-type': 'text/html' } }), cookies);
const json = (body: unknown, cookies: string[] = []) =>
  withCookies(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }), cookies);

/**
 * A fake BGA: the apex sends everyone to the language host; a session cookie in
 * `live` is signed in. `password` decides whether the sign-in post succeeds.
 */
function bga(opts: { password?: string } = {}) {
  let n = 0;
  const live = new Set<string>();
  const posts: string[] = [];
  const cookies: (string | undefined)[] = [];
  const fetchFn: HttpFetch = async (url, init) => {
    const cookie = new Headers(init.headers).get('cookie') ?? undefined;
    cookies.push(cookie);
    const sid = /PHPSESSID=([^;]+)/.exec(cookie ?? '')?.[1];
    const path = url.split('?')[0]!;
    if (path.startsWith(DIRECT_ORIGIN)) {
      return new Response(null, { status: 302, headers: { location: url.replace(DIRECT_ORIGIN, EN) } });
    }
    if (path === `${EN}${LOGIN_PATH}`) {
      posts.push(String(init.body));
      if (new URLSearchParams(String(init.body)).get('password') !== (opts.password ?? PASS)) {
        return json({ status: 1, data: { success: false, failed: true } });
      }
      const fresh = `signed${++n}`;
      live.add(fresh);
      return json({ status: 1, data: { success: true } }, [`PHPSESSID=${fresh}; path=/; secure; HttpOnly`]);
    }
    if (sid && live.has(sid)) return html(signedInPage);
    return html(anonPage, sid ? [] : ['PHPSESSID=anon; path=/']);
  };
  return { fetchFn, live, posts, cookies };
}

const cache = (password = PASS, env: Record<string, string> = {}) =>
  createSessionCache({ username: USER, password }, { BGA_SESSION_FILE: file, ...env });

const transport = (net: ReturnType<typeof bga>, password = PASS) =>
  new DirectTransport({
    credentials: { username: USER, password },
    version: '0.0.0-test',
    fetchFn: net.fetchFn,
    persistence: cache(password),
  });

describe('the BGA sign-in survives a restart', () => {
  it('a second transport reuses the saved cookies without posting the password', async () => {
    const net = bga();
    await transport(net).fetch({ path: '/gameinprogress', method: 'GET' });
    expect(net.posts).toHaveLength(1);

    // A restart: a fresh transport over the same file. No sign-in page, no password post.
    const before = net.cookies.length;
    const res = await transport(net).fetch({ path: '/gameinprogress', method: 'GET' });
    expect(res.body).toBe(signedInPage);
    expect(net.posts).toHaveLength(1);
    // Straight to the pinned language host with the saved session: one request, no redirect.
    expect(net.cookies.length - before).toBe(1);
    expect(net.cookies.at(-1)).toBe('PHPSESSID=signed1');
  });

  it('writes the file 0600 without the password', async () => {
    await transport(bga()).fetch({ path: '/gameinprogress', method: 'GET' });
    expect(readFileSync(file, 'utf8')).not.toContain(PASS);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('signs in again when the saved session has ended, and saves the new one', async () => {
    const net = bga();
    await transport(net).fetch({ path: '/gameinprogress', method: 'GET' });
    net.live.clear(); // BGA ended the session

    const t = transport(net);
    const page = await t.fetch({ path: '/gameinprogress', method: 'GET' });
    expect(page.body).toBe(anonPage); // what the client sees, before it asks for a new sign-in
    await t.reauthenticate();
    expect(net.posts).toHaveLength(2);

    await transport(net).fetch({ path: '/gameinprogress', method: 'GET' });
    expect(net.posts).toHaveLength(2);
    expect(net.cookies.at(-1)).toBe('PHPSESSID=signed2');
  });

  it('never restores a session saved under a different password', async () => {
    const net = bga({ password: 'changed-password' });
    await transport(bga()).fetch({ path: '/gameinprogress', method: 'GET' });
    await transport(net, 'changed-password').fetch({ path: '/gameinprogress', method: 'GET' });
    expect(net.posts).toHaveLength(1);
  });

  it('clears the file when BGA rejects the password, and posts it only once', async () => {
    const good = bga();
    await transport(good).fetch({ path: '/gameinprogress', method: 'GET' });
    good.live.clear();

    const bad = bga({ password: 'other' });
    // Same credentials as the saved session, but BGA now refuses them.
    const t = new DirectTransport({
      credentials: { username: USER, password: PASS },
      version: '0.0.0-test',
      fetchFn: bad.fetchFn,
      persistence: cache(),
    });
    await t.fetch({ path: '/gameinprogress', method: 'GET' });
    await expect(t.reauthenticate()).rejects.toBeInstanceOf(BgaLoginError);
    expect(bad.posts).toHaveLength(1);
    expect(existsSync(file)).toBe(false);
  });

  it('saves cookies BGA rotates after the sign-in', async () => {
    const net = bga();
    const base = net.fetchFn;
    net.fetchFn = async (url, init) => {
      const res = await base(url, init);
      return url.endsWith('/rotate') ? withCookies(res, ['PHPSESSID=signed1', 'extra=1; path=/']) : res;
    };
    const t = transport(net);
    await t.fetch({ path: '/gameinprogress', method: 'GET' });
    await t.fetch({ path: '/rotate', method: 'GET' });
    expect(cache()!.load()?.session.cookies).toEqual({ PHPSESSID: 'signed1', extra: '1' });
  });

  it('keeps working when the file cannot be written or cleared', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken: SyncStatePersistence<PersistedCookieSession<StoredJar>> = {
      load: () => null,
      save: () => {
        throw new Error('read-only data dir');
      },
      clear: () => {
        throw new Error('read-only data dir');
      },
    };
    const net = bga();
    const t = new DirectTransport({
      credentials: { username: USER, password: PASS },
      version: '0.0.0-test',
      fetchFn: net.fetchFn,
      persistence: broken,
    });
    await t.fetch({ path: '/gameinprogress', method: 'GET' });
    net.live.clear();
    await t.reauthenticate();
    expect(net.posts).toHaveLength(2);
    expect(report.mock.calls.some(([line]) => /could not cache the session/.test(String(line)))).toBe(true);
    report.mockRestore();
  });

  it.each([
    ['no cookies', { origin: EN }],
    ['a cookie that is not a string', { cookies: { PHPSESSID: 1 }, origin: EN }],
    ['an empty jar', { cookies: {}, origin: EN }],
    ['a host off BGA', { cookies: { PHPSESSID: 'x' }, origin: 'https://boardgamearena.com.example' }],
    ['plain http', { cookies: { PHPSESSID: 'x' }, origin: 'http://en.boardgamearena.com' }],
    ['no origin', { cookies: { PHPSESSID: 'x' } }],
  ])('ignores a saved record with %s', (_why, session) => {
    const c = cache()!;
    c.save({ session: session as never, sessionAt: Date.now() });
    expect(c.load()).toBeNull();
  });

  it('restores a well-formed record', () => {
    const c = cache()!;
    c.save({ session: { cookies: { PHPSESSID: 'x' }, origin: EN }, sessionAt: 1 });
    expect(c.load()?.session).toEqual({ cookies: { PHPSESSID: 'x' }, origin: EN });
  });

  it('is off with BGA_SESSION_CACHE=false', () => {
    expect(cache(PASS, { BGA_SESSION_CACHE: 'false' })).toBeNull();
  });
});
