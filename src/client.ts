// BgaClient — every call to Board Game Arena's XHR endpoints.
//
// BGA authenticates its XHR (`*.html` endpoints answering JSON) with the
// browser's session cookies AND a per-session request token that every signed-in
// HTML page embeds in inline script (`requestToken: '<alnum>'`). The token is
// sent as `X-Request-Token` alongside `X-Requested-With: XMLHttpRequest`.
//
// The token (and the signed-in user id, from the same page) is read ONCE per
// process (single-flight) from `/gameinprogress`, and re-read once when a call
// comes back auth-looking, before that call is retried exactly once. A page
// without a token is a signed-out browser.
//
// Every JSON answer is an envelope: `{status: 1, data}` on success,
// `{status: "0", error: "…"}` on failure. PHP serializes an empty associative
// array as `[]`, so a keyed map (`data.tables`, Can't Stop's `columns`) can
// arrive as an array — see {@link phpAssoc}.

import { codeUrl } from './game-code.js';
import { randomUUID } from 'node:crypto';
import {
  McpToolError,
  WriteOutcomeUnknownError,
  describeTransportFailure,
  fetchBounded,
  isTimeoutError,
  transportCauseCode,
  truncateErrorMessage,
} from '@chrischall/mcp-utils';
import { isBridgeTransport, type BgaTransport, type BridgeTransport, type FetchResult } from './transport.js';

export const ORIGIN = 'https://boardgamearena.com';

/** Any signed-in HTML page carries the token; this one is small and always present. */
export const SESSION_PAGE = '/gameinprogress';

/** Not signed in to BGA: the paired browser is signed out, or a direct sign-in left no session. */
export class BgaSessionError extends McpToolError {
  constructor(detail: string, mode: 'direct' | 'bridge' = 'bridge') {
    const hint =
      mode === 'direct'
        ? 'The server signed in with BGA_USERNAME / BGA_PASSWORD but Board Game Arena shows no signed-in user. ' +
          'Check that the account can sign in with a password at https://boardgamearena.com, then restart the server.'
        : `Open ${ORIGIN} in the browser paired with ContextMint Bridge, sign in, then retry.`;
    super(`Not signed in to Board Game Arena (${detail}). ${hint}`, { kind: 'session_expired', hint, status: 401 });
    this.name = 'BgaSessionError';
  }
}

/** BGA answered with a non-2xx status or a failure envelope. */
export class BgaApiError extends McpToolError {
  constructor(message: string, status?: number, hint?: string) {
    super(message, { kind: 'http', ...(status !== undefined ? { status } : {}), ...(hint ? { hint } : {}) });
    this.name = 'BgaApiError';
  }
}

/** The request token embedded in a signed-in page, or undefined when signed out. */
export function extractRequestToken(html: string): string | undefined {
  return /requestToken['"]?\s*:\s*['"]([A-Za-z0-9]+)['"]/.exec(html)?.[1];
}

/**
 * The signed-in user's numeric id from the same page (`'user_id': '<digits>'`). An anonymous
 * visitor's page carries a NEGATIVE id (and a request token): that, or 0, is no user.
 */
export function extractUserId(html: string): string | undefined {
  const id = /(?<![A-Za-z0-9_])['"]?user_id['"]?\s*:\s*['"]?(-?\d+)['"]?/.exec(html)?.[1];
  return id !== undefined && /^[1-9]\d*$/.test(id) ? id : undefined;
}

export type QueryValue = string | number | boolean | undefined | null | ReadonlyArray<string | number | boolean>;

/**
 * Build `path?query` the way BGA's client does: booleans as `true`/`false`,
 * arrays as repeated `key[]`; undefined/null/'' values dropped.
 */
export function withQuery(path: string, query?: Record<string, QueryValue>): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) {
      for (const item of v) params.append(`${k}[]`, String(item));
    } else {
      params.append(k, String(v));
    }
  }
  const qs = params.toString();
  return qs ? `${path}${path.includes('?') ? '&' : '?'}${qs}` : path;
}

export { phpAssoc } from './records.js';
import { phpAssoc } from './records.js';

/** A fresh `lock` id (uuid v4) — BGA's client sends one with every game action. */
export function newLockId(): string {
  return randomUUID();
}

interface Session {
  token: string;
  userId: string;
}

/** A failure that may mean a stale token: retried once with a fresh one. */
class AuthLooking extends Error {}

/** Fetches a public URL (a game's client code, a wiki page): global fetch by default, a stub in tests. */
export type CodeFetch = (url: string) => Promise<{ status: number; body: string }>;

const CODE_LIMIT = 8 * 1024 * 1024;
/** BGA's public wiki (game help and tips pages). */
export const WIKI_API = 'https://en.doc.boardgamearena.com/api.php';

const defaultCodeFetch: CodeFetch = async (url) => {
  // Bounded: the timer covers the body read and a page over CODE_LIMIT is refused while streaming.
  const res = await fetchBounded(url, { redirect: 'error' }, { timeoutMs: 20_000, maxBytes: CODE_LIMIT, service: 'Board Game Arena' });
  return { status: res.status, body: res.ok ? res.body : '' };
};

export interface BgaClientOptions {
  transport: BgaTransport;
  /** How a game's public client code is fetched (tests pass a stub). */
  codeFetch?: CodeFetch;
}

export class BgaClient {
  private readonly transport: BgaTransport;
  private readonly codeFetch: CodeFetch;
  private session: Session | undefined;
  private sessionInFlight: Promise<Session> | undefined;

  constructor(opts: BgaClientOptions) {
    this.transport = opts.transport;
    this.codeFetch = opts.codeFetch ?? defaultCodeFetch;
  }

  /**
   * GET an HTML page of the site (relative to its root) through the signed-in tab, e.g. a game page
   * `/<gameserver>/<game>?table=<id>`. Returns the page text.
   */
  async pageGet(path: string, query?: Record<string, QueryValue>): Promise<string> {
    if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith('//')) {
      throw new BgaApiError(`BGA paths must be relative to ${ORIGIN}: ${JSON.stringify(path)}`);
    }
    const full = withQuery(`/${path.replace(/^\/+/, '')}`, query);
    const res = await this.transport.fetch({ path: full, method: 'GET' });
    if (res.status < 200 || res.status >= 300) {
      throw new BgaApiError(`Board Game Arena GET ${full.split('?')[0]} failed with HTTP ${res.status}`, res.status);
    }
    return res.body;
  }

  /**
   * A game's public client code from x.boardgamearena.net (no session needed; not through the bridge).
   * Only the game-code URL pattern is fetched (see codeUrl). Undefined when the file does not exist.
   */
  async codeGet(game: string, version: string, file: string): Promise<string | undefined> {
    const url = codeUrl(game, version, file);
    const res = await this.codeFetch(url);
    if (res.status === 404 || res.status === 403) return undefined;
    if (res.status < 200 || res.status >= 300) {
      throw new BgaApiError(`Fetching the game's code (${file}) failed with HTTP ${res.status}`, res.status);
    }
    if (res.body.length > CODE_LIMIT) throw new BgaApiError(`The game's code (${file}) is larger than expected.`);
    return res.body;
  }

  /**
   * A page of BGA's public wiki as wikitext: `Gamehelp<game>` (the rules) or `Tips <game>` (strategy).
   * Undefined when the page does not exist. Fetched directly (public; no session), from en.doc only.
   */
  async wikiPage(title: string): Promise<string | undefined> {
    if (!/^(?:Gamehelp[a-z0-9_]{1,64}|Tips [a-z0-9_]{1,64})$/.test(title)) {
      throw new BgaApiError(`Not a BGA game wiki page: ${JSON.stringify(title)}`);
    }
    const url =
      `${WIKI_API}?action=parse&format=json&formatversion=2&redirects=1&prop=wikitext&page=` + encodeURIComponent(title);
    const res = await this.codeFetch(url);
    if (res.status === 404) return undefined;
    if (res.status < 200 || res.status >= 300) throw new BgaApiError(`Reading the BGA wiki failed with HTTP ${res.status}`, res.status);
    if (res.body.length > CODE_LIMIT) throw new BgaApiError('The wiki page is larger than expected.');
    let parsed: { parse?: { wikitext?: unknown }; error?: { code?: string } };
    try {
      parsed = JSON.parse(res.body) as typeof parsed;
    } catch {
      throw new BgaApiError('The BGA wiki answered with something other than JSON.');
    }
    if (parsed.error?.code === 'missingtitle') return undefined;
    const text = parsed.parse?.wikitext;
    if (typeof text !== 'string') throw new BgaApiError(`The BGA wiki refused the request (${parsed.error?.code ?? 'no wikitext'}).`);
    return text;
  }

  async start(): Promise<void> {
    await this.transport.start();
  }

  async close(): Promise<void> {
    await this.transport.close();
  }

  /** How this server reaches BGA: signing in itself (`direct`) or through the browser bridge. */
  get mode(): 'direct' | 'bridge' {
    return this.transport.kind === 'direct' ? 'direct' : 'bridge';
  }

  /** The browser bridge, when requests ride it (undefined in direct mode). */
  bridge(): BridgeTransport | undefined {
    return isBridgeTransport(this.transport) ? this.transport : undefined;
  }

  /** The signed-in user's BGA id. */
  async userId(): Promise<string> {
    return (await this.ensureSession()).userId;
  }

  /**
   * Re-read the session page now (the healthcheck probe). Returns a short
   * status line naming the user id — never the token.
   */
  async refreshSession(): Promise<string> {
    this.session = undefined;
    const s = await this.ensureSession();
    return `signed in to Board Game Arena as user ${s.userId}`;
  }

  /**
   * GET a BGA XHR endpoint (`path` relative to the site root) with the token
   * headers, unwrap the envelope and return `data`. A `data.tables` sent as
   * `[]` comes back as `{}`.
   */
  async bgaGet<T = unknown>(path: string, query?: Record<string, QueryValue>): Promise<T> {
    return this.request<T>(path, query, false);
  }

  /**
   * Send a game action (a move). BGA's game actions are GETs too, so this is
   * {@link bgaGet} with write-outcome semantics: a refusal envelope or a 4xx is
   * a plain error (nothing happened), but a 5xx, a timeout, or any transport
   * failure that may have come after the request went out (a reset or cut-off
   * connection) is a {@link WriteOutcomeUnknownError} — the move may have been
   * played, so it must be checked, never blindly re-sent. Only a failure that
   * provably came before sending (see {@link mayHaveBeenSent}) stays a plain
   * error. A stale token (refused before acting) is still re-read and retried once.
   */
  async bgaAction<T = unknown>(path: string, query?: Record<string, QueryValue>): Promise<T> {
    return this.request<T>(path, query, true);
  }

  /**
   * POST a form to a BGA XHR endpoint, as BGA's own `ajaxcall(…, "post")` does (the chat input sends
   * its message this way). Same token headers, envelope and write-outcome semantics as
   * {@link bgaAction}; the fields go in an `application/x-www-form-urlencoded` body, not the URL.
   */
  async bgaPostAction<T = unknown>(path: string, form: Record<string, QueryValue>): Promise<T> {
    return this.request<T>(path, form, true, 'POST');
  }

  private async request<T>(
    path: string,
    query: Record<string, QueryValue> | undefined,
    action: boolean,
    method: 'GET' | 'POST' = 'GET',
  ): Promise<T> {
    if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith('//')) {
      throw new BgaApiError(`BGA paths must be relative to ${ORIGIN}: ${JSON.stringify(path)}`);
    }
    const post = method === 'POST';
    const full = withQuery(`/${path.replace(/^\/+/, '')}`, post ? undefined : query);
    // withQuery's encoding (arrays as key[]) is reused for the form body: everything after its "?".
    const body = post ? (withQuery('/', query).split('?')[1] ?? '') : undefined;
    const bare = full.split('?')[0]!;
    for (let attempt = 1; ; attempt++) {
      const { token } = await this.ensureSession();
      let res: FetchResult;
      try {
        res = await this.transport.fetch({
          path: full,
          method,
          headers: {
            'X-Request-Token': token,
            'X-Requested-With': 'XMLHttpRequest',
            ...(post ? { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' } : {}),
          },
          ...(body !== undefined ? { body } : {}),
        });
      } catch (e) {
        if (action && mayHaveBeenSent(e)) throw unknownOutcome(bare, e, method);
        throw describeFailure(e);
      }
      if (action && res.status >= 500) throw unknownOutcome(bare, new BgaApiError(`HTTP ${res.status}`, res.status), method);
      try {
        return normalizeData(this.unwrap(full, res, method)) as T;
      } catch (e) {
        if (!(e instanceof AuthLooking)) throw e;
        this.session = undefined;
        if (attempt === 1) continue;
        // The token was just re-read from a signed-in page, so this is not a
        // sign-in problem: the endpoint itself has nothing to serve (e.g. the
        // history of a just-finished table answers an HTML page).
        throw new BgaApiError(
          `${method} ${bare} ${e.message} even with a fresh request token while signed in — ` +
            'the endpoint is unavailable for this request (a finished table, a wrong game server, or BGA maintenance).',
        );
      }
    }
  }

  private unwrap(path: string, res: FetchResult, method: 'GET' | 'POST' = 'GET'): unknown {
    const bare = path.split('?')[0];
    if (res.status === 401 || res.status === 403) throw new AuthLooking(`answered HTTP ${res.status}`);
    if (res.status < 200 || res.status >= 300) {
      throw new BgaApiError(
        `Board Game Arena ${method} ${bare} failed with HTTP ${res.status}`,
        res.status,
        res.status >= 500 ? 'BGA may be busy or in maintenance; retry shortly.' : undefined,
      );
    }
    let json: unknown;
    try {
      json = JSON.parse(res.body);
    } catch {
      // An HTML page where JSON was expected: BGA serves its sign-in page.
      throw new AuthLooking('answered an HTML page instead of JSON');
    }
    const env = (json ?? {}) as { status?: unknown; code?: unknown; data?: unknown; results?: unknown; error?: unknown };
    // Most endpoints answer {status, data}; the game catalogue (gameDetails) answers {status, results}.
    if (env.status === 1 || env.status === '1') return env.data ?? env.results;
    const said = typeof env.error === 'string' && env.error.trim() ? env.error.trim() : 'no error text';
    // A stale request token is BGA's code 806, or an error that names the REQUEST token. A game's own
    // refusal can mention tokens ("You do not have enough tokens to do this"): that is not one.
    if (Number(env.code) === STALE_TOKEN_CODE || /request.?token/i.test(said)) {
      throw new AuthLooking(`refused the request token (${truncateErrorMessage(said, 200)})`);
    }
    throw new BgaApiError(`Board Game Arena refused ${method} ${bare}: ${truncateErrorMessage(said, 300)}`);
  }

  private async ensureSession(): Promise<Session> {
    if (this.session) return this.session;
    if (!this.sessionInFlight) {
      this.sessionInFlight = (async () => {
        const read = async () => {
          const res = await this.transport.fetch({ path: SESSION_PAGE, method: 'GET' });
          if (res.status >= 400) {
            throw new BgaApiError(
              `Board Game Arena answered HTTP ${res.status} while reading the session token.`,
              res.status,
            );
          }
          return { token: extractRequestToken(res.body), userId: extractUserId(res.body) };
        };
        let page = await read();
        // BGA embeds a request token for anonymous visitors too, so a transport that signs itself in
        // treats a page without a signed-in user as a lost session: sign in again once, then re-read.
        if ((!page.token || !page.userId) && this.transport.reauthenticate) {
          await this.transport.reauthenticate();
          page = await read();
          if (!page.userId) throw new BgaSessionError('no signed-in user after signing in', this.mode);
        }
        if (!page.token) throw new BgaSessionError('no request token on the page', this.mode);
        // An anonymous page (a signed-out browser) still carries a token, with a negative user_id: in
        // either mode, no positive user id is not signed in, so the healthcheck and every tool agree.
        if (!page.userId) throw new BgaSessionError('no signed-in user on the page', this.mode);
        const s: Session = { token: page.token, userId: page.userId };
        this.session = s;
        return s;
      })().finally(() => {
        this.sessionInFlight = undefined;
      });
    }
    return this.sessionInFlight;
  }
}

/** BGA's failure-envelope code for a stale request token (also seen on sign-in). */
const STALE_TOKEN_CODE = 806;

/** Socket / DNS / TLS codes that mean the request never reached BGA. */
const NOT_SENT_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'EAI_NONAME', 'ECONNREFUSED']);
const CERT_CODE = /CERT|^UNABLE_TO_VERIFY_LEAF_SIGNATURE$/;

/**
 * Errors our transports throw before the request goes out: a direct sign-in that failed, or a bridge
 * that could not hand the request to a browser tab.
 */
const NOT_SENT_ERRORS = new Set([
  'BgaLoginError',
  'FetchproxyBridgeDownError',
  'FetchproxyNoTabError',
  'FetchproxyTabOpeningError',
  'FetchproxyScopeError',
  'FetchproxySessionNotReadyError',
  'FetchproxyHelloRejectedError',
  'FetchproxyProtocolVersionError',
  'FetchproxyExtensionUpdateRequiredError',
  'FetchproxyCapabilityUnavailableError',
]);

/**
 * Whether a transport failure may have come after the request reached BGA. True unless it provably
 * came before sending: DNS (ENOTFOUND, EAI_AGAIN), a refused connection, an untrusted certificate,
 * or one of {@link NOT_SENT_ERRORS}. A reset socket (`fetch failed` / ECONNRESET), a body cut off
 * mid-read (`terminated`) and a timeout all count as sent.
 */
function mayHaveBeenSent(e: unknown): boolean {
  if (isTimeoutError(e)) return true;
  const name = e && typeof e === 'object' ? (e as { name?: unknown }).name : undefined;
  if (typeof name === 'string' && NOT_SENT_ERRORS.has(name)) return false;
  const code = transportCauseCode(e);
  return !(code !== undefined && (NOT_SENT_CODES.has(code) || CERT_CODE.test(code)));
}

/** A transport failure, said with BGA's host and the cause instead of undici's bare "fetch failed" / "terminated". */
function describeFailure(e: unknown): unknown {
  const described = describeTransportFailure(e, ORIGIN, 'Board Game Arena');
  if (described) return described;
  if (e instanceof TypeError && e.message === 'terminated') {
    return new McpToolError(
      `Board Game Arena (${new URL(ORIGIN).host}) closed the connection before the answer was complete (terminated).`,
      { kind: 'transport', hint: 'Retry shortly; BGA may be busy or in maintenance.', cause: e },
    );
  }
  return e;
}

/** A game action that was sent but got no usable answer: it may have been played. */
function unknownOutcome(bare: string, cause: unknown, method: 'GET' | 'POST' = 'GET'): WriteOutcomeUnknownError {
  return new WriteOutcomeUnknownError('Board Game Arena', method, {
    cause,
    hint:
      method === 'POST'
        ? `The request (${bare}) may have gone through. Check before trying again; do not resend blindly.`
        : `The move (${bare}) may have been played. Re-read the table (bga_get_game_state) before trying again; ` +
          'do not resend blindly.',
  });
}

/** `data.tables` may be PHP's `[]` for "no tables" — make it the map it stands for. */
function normalizeData(data: unknown): unknown {
  if (data && typeof data === 'object' && !Array.isArray(data) && 'tables' in data) {
    const d = data as Record<string, unknown>;
    if (Array.isArray(d.tables)) return { ...d, tables: phpAssoc(d.tables) };
  }
  return data;
}
