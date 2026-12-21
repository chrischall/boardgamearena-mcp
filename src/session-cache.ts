import {
  createEnvSessionCache,
  credentialBinding,
  reportCacheWriteFailure as cacheWriteReporter,
  type PersistedCookieSession,
  type SyncStatePersistence,
} from '@chrischall/mcp-utils/session';
import type { DirectCredentials } from './transport-direct.js';

/** What goes on disk: the signed-in cookie jar, and the language host BGA pinned. */
export interface StoredJar {
  cookies: Record<string, string>;
  origin: string;
}

/** An https boardgamearena.com origin, as the transport would have pinned. */
function isBgaOrigin(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  try {
    const u = new URL(raw);
    const host = u.hostname === 'boardgamearena.com' || u.hostname.endsWith('.boardgamearena.com');
    return u.protocol === 'https:' && host && u.origin === raw;
  } catch {
    return false;
  }
}

/** Guard the stored envelope: a non-empty jar of string cookies, a BGA origin and a sign-in time. */
function isStored(raw: unknown): raw is PersistedCookieSession<StoredJar> {
  if (raw === null || typeof raw !== 'object') return false;
  const r = raw as Partial<PersistedCookieSession<StoredJar>>;
  if (typeof r.sessionAt !== 'number') return false;
  const s = r.session as Partial<StoredJar> | null | undefined;
  if (s === null || typeof s !== 'object' || !isBgaOrigin(s.origin)) return false;
  const c = s.cookies;
  if (c === null || typeof c !== 'object') return false;
  const values = Object.values(c);
  return values.length > 0 && values.every((v) => typeof v === 'string');
}

/**
 * The direct sign-in's session cache, or `null` when it must not be used
 * (`BGA_SESSION_CACHE=false`, or no username and password to bind to). The
 * file is `BGA_SESSION_FILE`, else
 * `<MCP_DATA_DIR|HOME>/.boardgamearena-mcp/session.json`, written 0600 in a
 * 0700 directory.
 *
 * BGA locks sign-in after three wrong passwords, and a server that restarts
 * often would otherwise post the password on every start. With the cache, a
 * restart reuses the saved cookies; one BGA has ended is dropped (file
 * included) and replaced by one sign-in.
 *
 * The record is bound to the username (case-folded) and password that signed
 * in, so changing either discards it. Only a salted digest of that binding is
 * written, never the password. The session cookies ARE on disk in plaintext;
 * set `BGA_SESSION_CACHE=false` on a shared or backed-up machine to keep the
 * session in memory only.
 */
export function createSessionCache(
  credentials: DirectCredentials,
  env: NodeJS.ProcessEnv = process.env,
): SyncStatePersistence<PersistedCookieSession<StoredJar>> | null {
  return createEnvSessionCache<PersistedCookieSession<StoredJar>>({
    env,
    envPrefix: 'BGA',
    subdir: '.boardgamearena-mcp',
    boundTo: credentialBinding('login', credentials.username, credentials.password),
    validate: (raw) => (isStored(raw) ? raw : null),
  });
}

/**
 * Report a cache write that failed. Not fatal: the transport can sign in
 * again, so a lost write costs the next start a sign-in rather than access.
 * stderr only; stdout is the JSON-RPC channel.
 */
export const reportCacheWriteFailure = cacheWriteReporter('boardgamearena-mcp', { consequence: 'sign in again' });
