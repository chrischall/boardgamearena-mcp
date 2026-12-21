// Direct transport: this process talks to Board Game Arena itself, signed in
// with the user's BGA username and password (BGA_USERNAME / BGA_PASSWORD).
// It is the default whenever both are set; without them the server falls back
// to the browser bridge (src/transport-fetchproxy.ts).
//
// BGA's sign-in is one form post, the same one its own sign-in page sends:
// POST /account/auth/loginUserWithPassword.html with username, password,
// remember_me and the request token every page embeds (anonymous pages too),
// sent again as X-Request-Token. Success sets the session cookies. There is no
// captcha or second factor on that path.
//
// BGA allows three wrong passwords before it locks sign-in (`wait_until`), so
// a rejected password is FINAL for this process: it is never retried, and every
// later call answers the same error until the server restarts with new
// credentials. A lockout is held until its end time without another attempt.
//
// Cookies are keyed by name (mcp-utils mergeSetCookies) and sent to every
// boardgamearena.com host. Given a `persistence` (src/session-cache.ts), the
// signed-in jar is saved and the next process starts from it, so a restart
// does not post the password again; a session BGA has ended, or a rejected
// password, clears it. Every hop is one fetchBounded call: its
// timer covers the body read, a tool call's cancellation aborts it, and an answer
// over the body cap is refused rather than buffered whole. The apex redirects to a language host
// (en.boardgamearena.com); the first redirect pins that host for the session.

import { McpToolError, fetchBounded, mergeSetCookies, truncateErrorMessage } from '@chrischall/mcp-utils';
import { BgaApiError, extractRequestToken, extractUserId } from './client.js';
import type { BgaTransport, FetchInit, FetchResult } from './transport.js';
import type { PersistedCookieSession, SyncStatePersistence } from '@chrischall/mcp-utils/session';
import { reportCacheWriteFailure, type StoredJar } from './session-cache.js';

export const DIRECT_ORIGIN = 'https://boardgamearena.com';
/** Any page carries a request token; this one is BGA's own sign-in page. */
export const LOGIN_PAGE = '/account';
export const LOGIN_PATH = '/account/auth/loginUserWithPassword.html';

const MAX_REDIRECTS = 5;
const DEFAULT_TIMEOUT_MS = 30_000;
/** The largest answer read (a game's gamedatas are the biggest, at a few MB). */
const DEFAULT_MAX_BODY_BYTES = 32 * 1024 * 1024;
/** BGA's "request token" refusal: refresh the token and retry once. */
const CSRF_CODE = 806;

export interface DirectCredentials {
  username: string;
  password: string;
}

export type HttpFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface DirectTransportOptions {
  credentials: DirectCredentials;
  version: string;
  /** The network (global fetch by default; tests pass a script). */
  fetchFn?: HttpFetch;
  timeoutMs?: number;
  /** The largest response body read; a bigger one is a ResponseTooLargeError. */
  maxBodyBytes?: number;
  now?: () => number;
  /** Where the signed-in cookies are kept between restarts; absent or null keeps them in memory only. */
  persistence?: SyncStatePersistence<PersistedCookieSession<StoredJar>> | null;
}

const CRED_HINT = 'Check BGA_USERNAME / BGA_PASSWORD (your Board Game Arena sign-in) and restart the server.';

/** Signing in to Board Game Arena failed. Never carries the password. */
export class BgaLoginError extends McpToolError {
  constructor(message: string, kind: 'credential_rejected' | 'http' | 'unknown', hint: string = CRED_HINT) {
    super(message, { kind, hint, ...(kind === 'credential_rejected' ? { status: 401 } : {}) });
    this.name = 'BgaLoginError';
  }
}

/** Is this a host this transport may talk to? https and boardgamearena.com or a subdomain only. */
function allowedHost(u: URL): boolean {
  return u.protocol === 'https:' && (u.hostname === 'boardgamearena.com' || u.hostname.endsWith('.boardgamearena.com'));
}

export class DirectTransport implements BgaTransport {
  readonly kind = 'direct' as const;
  private readonly creds: DirectCredentials;
  private readonly fetchFn: HttpFetch;
  private readonly timeoutMs: number;
  private readonly maxBodyBytes: number;
  private readonly now: () => number;
  private readonly userAgent: string;
  private readonly jar = new Map<string, string>();
  private origin = DIRECT_ORIGIN;
  private signedIn = false;
  private signingIn: Promise<void> | undefined;
  /** A sign-in failure that must not be retried, and until when (Infinity: until restart). */
  private blocked: { error: BgaLoginError; until: number } | undefined;
  private readonly persistence: SyncStatePersistence<PersistedCookieSession<StoredJar>> | null;
  /** The saved session is read once per process; after that memory is the truth. */
  private restored = false;
  /** The jar as last saved, so an unchanged one is not written again. */
  private savedJar = '';

  constructor(opts: DirectTransportOptions) {
    this.creds = opts.credentials;
    this.fetchFn = opts.fetchFn ?? ((url, init) => fetch(url, init));
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxBodyBytes = opts.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
    this.now = opts.now ?? Date.now;
    this.userAgent = `boardgamearena-mcp/${opts.version}`;
    this.persistence = opts.persistence ?? null;
  }

  /** Nothing to start: the first request signs in. */
  async start(): Promise<void> {}

  async close(): Promise<void> {
    this.jar.clear();
    this.signedIn = false;
  }

  async fetch(init: FetchInit): Promise<FetchResult> {
    await this.ensureSignedIn();
    return this.send(init.method, init.path, init.headers, init.body);
  }

  /** The session was lost (the client saw a signed-out page): sign in again. */
  async reauthenticate(): Promise<void> {
    this.signedIn = false;
    // The saved session is the one that just failed: never read it back.
    this.forget();
    await this.ensureSignedIn();
  }

  private async ensureSignedIn(): Promise<void> {
    if (this.blocked) {
      if (this.now() < this.blocked.until) throw this.blocked.error;
      this.blocked = undefined;
    }
    if (this.signedIn) return;
    if (this.restore()) return;
    this.signingIn ??= this.signIn().finally(() => {
      this.signingIn = undefined;
    });
    return this.signingIn;
  }

  private async signIn(): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      const page = await this.send('GET', LOGIN_PAGE);
      if (extractUserId(page.body) !== undefined) {
        // The cookies already hold a signed-in session.
        this.signedIn = true;
        this.save();
        return;
      }
      const token = extractRequestToken(page.body);
      if (!token) {
        throw new BgaLoginError(
          `Board Game Arena's sign-in page (HTTP ${page.status}) carried no request token.`,
          'http',
          'BGA may be in maintenance; retry shortly.',
        );
      }
      const form = new URLSearchParams({
        username: this.creds.username,
        password: this.creds.password,
        remember_me: 'true',
        request_token: token,
      });
      const res = await this.send(
        'POST',
        LOGIN_PATH,
        {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          'X-Request-Token': token,
          'X-Requested-With': 'XMLHttpRequest',
        },
        form.toString(),
      );
      let env: { status?: unknown; code?: unknown; error?: unknown; data?: Record<string, unknown> };
      try {
        env = JSON.parse(res.body) as typeof env;
      } catch {
        throw new BgaLoginError(`Board Game Arena answered the sign-in with HTTP ${res.status} and no JSON.`, 'http');
      }
      if (env.status !== 1 && env.status !== '1') {
        if (Number(env.code) === CSRF_CODE && attempt === 1) continue;
        const said = typeof env.error === 'string' ? truncateErrorMessage(env.error, 200) : 'no error text';
        throw new BgaLoginError(`Board Game Arena refused the sign-in request (${said}).`, 'http');
      }
      const d = env.data ?? {};
      if (d.success === true) {
        this.signedIn = true;
        this.save();
        return;
      }
      const waitUntil = Number(d.wait_until);
      if (Number.isFinite(waitUntil) && waitUntil * 1000 > this.now()) {
        const at = new Date(waitUntil * 1000).toISOString();
        return this.block(
          new BgaLoginError(
            `Board Game Arena has locked sign-in after too many attempts, until ${at}. No attempt is made before then.`,
            'credential_rejected',
          ),
          waitUntil * 1000,
        );
      }
      if (d.failed) {
        return this.block(
          new BgaLoginError(
            'Board Game Arena rejected the username or password. To protect the account from a lockout (BGA ' +
              'allows 3 wrong attempts), no further sign-in is attempted until the server restarts.',
            'credential_rejected',
          ),
          Infinity,
        );
      }
      const said = typeof d.message === 'string' ? truncateErrorMessage(d.message, 200) : 'no reason given';
      return this.block(new BgaLoginError(`Board Game Arena refused the sign-in (${said}).`, 'credential_rejected'), Infinity);
    }
  }

  private block(error: BgaLoginError, until: number): never {
    this.blocked = { error, until };
    this.forget();
    throw error;
  }

  /** Start from the session an earlier process saved, at most once per process. */
  private restore(): boolean {
    if (this.restored || !this.persistence) return false;
    this.restored = true;
    const rec = this.persistence.load();
    if (!rec) return false;
    this.jar.clear();
    for (const [k, v] of Object.entries(rec.session.cookies)) this.jar.set(k, v);
    this.origin = rec.session.origin;
    this.savedJar = this.jarText();
    this.signedIn = true;
    return true;
  }

  private jarText(): string {
    return JSON.stringify([...this.jar]);
  }

  /** Save the signed-in jar when it changed. A failed write is reported, never fatal. */
  private save(): void {
    this.restored = true;
    if (!this.persistence || !this.signedIn) return;
    const text = this.jarText();
    if (text === this.savedJar) return;
    try {
      this.persistence.save({ session: { cookies: Object.fromEntries(this.jar), origin: this.origin }, sessionAt: this.now() });
      this.savedJar = text;
    } catch (err) {
      reportCacheWriteFailure(err);
    }
  }

  /** Delete the saved session, so one that failed is never read back. */
  private forget(): void {
    this.restored = true;
    this.savedJar = '';
    try {
      this.persistence?.clear();
    } catch (err) {
      reportCacheWriteFailure(err);
    }
  }

  /** One request, following redirects within boardgamearena.com and keeping the cookies they set. */
  private async send(
    method: 'GET' | 'POST',
    path: string,
    headers: Record<string, string> = {},
    body?: string,
  ): Promise<FetchResult> {
    let url = new URL(path, this.origin);
    for (let hop = 0; ; hop++) {
      if (!allowedHost(url)) throw new BgaApiError(`Board Game Arena redirected off its site, to ${url.origin}; not followed.`);
      const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
      const res = await fetchBounded(
        url.toString(),
        {
          method,
          headers: { 'User-Agent': this.userAgent, ...headers, ...(cookie ? { Cookie: cookie } : {}) },
          ...(body !== undefined && method === 'POST' ? { body } : {}),
          redirect: 'manual',
        },
        {
          timeoutMs: this.timeoutMs,
          maxBytes: this.maxBodyBytes,
          service: 'Board Game Arena',
          fetchImpl: ((u: string | URL | Request, init?: RequestInit) => this.fetchFn(String(u), init ?? {})) as typeof fetch,
        },
      );
      mergeSetCookies(this.jar, res.headers);
      // BGA may rotate a cookie mid-session: keep the saved copy current.
      if (this.signedIn) this.save();
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        if (hop >= MAX_REDIRECTS) throw new BgaApiError(`Board Game Arena redirected more than ${MAX_REDIRECTS} times.`);
        const next = new URL(location, url);
        if (!allowedHost(next)) throw new BgaApiError(`Board Game Arena redirected off its site, to ${next.origin}; not followed.`);
        // The apex sends every visitor to a language host: pin it for later requests.
        if (next.origin !== url.origin) this.origin = next.origin;
        if (res.status !== 307 && res.status !== 308) {
          method = 'GET';
          body = undefined;
        }
        url = next;
        continue;
      }
      return { status: res.status, body: res.body, url: url.toString() };
    }
  }
}
