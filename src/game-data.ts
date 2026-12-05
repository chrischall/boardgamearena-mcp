// Generic exploration of any game's data and code: an outline of a game's gamedatas
// (so a model can find where a game keeps its board, its corners, its scores…), a
// path into it, and a text search of the game's client code (to learn what a field
// means from how the game's own code uses it).

import type { Rec } from './records.js';

const MAX_STR = 80;
const SAMPLE_KEYS = 10;

/**
 * An object used as a map (keyed by ids) rather than a record of named fields: every key a
 * number, or so many keys (over 60) that listing them all would bury the rest.
 */
const isMap = (o: Rec): boolean => {
  const keys = Object.keys(o);
  return keys.length > 60 || (keys.length > 0 && keys.every((k) => /^-?\d+$/.test(k)));
};

/**
 * A compact picture of a value: records keep their field names; maps and lists show their
 * size, a few keys and the shape of one entry; long strings are cut. `depth` levels deep.
 */
export function outline(v: unknown, depth = 3): unknown {
  if (typeof v === 'string') return v.length > MAX_STR ? `${v.slice(0, MAX_STR)}… (${v.length} chars)` : v;
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) {
    if (depth <= 0 || v.length === 0) return { type: 'array', size: v.length };
    return { type: 'array', size: v.length, each: outline(v[0], depth - 1) };
  }
  const o = v as Rec;
  const keys = Object.keys(o);
  if (isMap(o)) {
    if (depth <= 0) return { type: 'object', size: keys.length };
    return { type: 'object', size: keys.length, keys: keys.slice(0, SAMPLE_KEYS), each: outline(o[keys[0]!], depth - 1) };
  }
  if (depth <= 0) return { type: 'object', size: keys.length, keys: keys.slice(0, SAMPLE_KEYS) };
  return Object.fromEntries(keys.map((k) => [k, outline(o[k], depth - 1)]));
}

/**
 * The value at a dotted path (`circuitDatas.corners.12.speed`; list items by index). Own properties
 * only: `constructor`, `toString` or `__proto__` are not the game's data.
 */
export function pickPath(root: unknown, path: string): unknown {
  let cur: unknown = root;
  for (const part of path.split('.').filter(Boolean)) {
    if (cur === null || typeof cur !== 'object') return undefined;
    if (Array.isArray(cur)) {
      const i = Number(part);
      cur = Number.isInteger(i) && i >= 0 ? cur[i] : undefined;
    } else {
      cur = Object.hasOwn(cur, part) ? (cur as Rec)[part] : undefined;
    }
    if (cur === undefined) return undefined;
  }
  return cur;
}

/** The keys at the deepest part of `path` that exists, for a helpful error. */
export function keysNear(root: unknown, path: string): { at: string; keys: string[] } {
  const parts = path.split('.').filter(Boolean);
  for (let n = parts.length - 1; n >= 0; n--) {
    const at = parts.slice(0, n).join('.');
    const v = n === 0 ? root : pickPath(root, at);
    if (v && typeof v === 'object') return { at: at || '(top)', keys: Object.keys(v).slice(0, 40) };
  }
  return { at: '(top)', keys: [] };
}

/**
 * Every case-insensitive occurrence of `query` in `code`: the total, and up to `max` snippets
 * (`context` characters either side); a hit inside the previous snippet is not repeated.
 */
export function searchCode(code: string, query: string, context = 200, max = 8): { total: number; hits: string[] } {
  const hay = code.toLowerCase();
  const needle = query.toLowerCase();
  const hits: string[] = [];
  let total = 0;
  let shownTo = -1;
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) {
    total++;
    if (hits.length >= max || i < shownTo) continue;
    const from = Math.max(0, i - context);
    const to = Math.min(code.length, i + needle.length + context);
    hits.push(code.slice(from, to));
    shownTo = to;
  }
  return { total, hits };
}
