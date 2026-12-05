// Shared readers for BGA's loosely typed JSON (table records, gamedatas, account answers).
// PHP sends an empty map as `[]` and numbers as strings, so every reader is forgiving: `str` and
// `int` read numbers sent as strings (and back), which mcp-utils' stricter asString/asNumber do not.
import { asRecord, type JsonRecord } from '@chrischall/mcp-utils';

export type Rec = JsonRecord;

/** An object as is; anything else (a list, a scalar, null) as `{}`. */
export const asRec = (v: unknown): Rec => asRecord(v) ?? {};

/** A string, or a finite number as its string; anything else undefined. */
export const str = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : undefined;

/** An integer, or an integer-looking string as its number; anything else undefined. */
export const int = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^-?\d+$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isInteger(n) ? n : undefined;
};

/**
 * PHP's map-or-list: BGA sends a map keyed "0","1",… as a JSON list (and an empty map as `[]`).
 * A list becomes `{index: item}`, an object stays as is, anything else becomes `{}`.
 */
export function phpAssoc<T = unknown>(v: unknown): Record<string, T> {
  if (Array.isArray(v)) return Object.fromEntries(v.map((x, i) => [String(i), x as T]));
  if (v && typeof v === 'object') return v as Record<string, T>;
  return {};
}
