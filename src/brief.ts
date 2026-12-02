/**
 * The `view: "brief"` rung of a canonical read (mcp-host's context-groups
 * contract): one line per item, at most 120 characters,
 * `title — <ISO date | no date> — <status>`. Lines starting `-- ` are NOTES,
 * not items (`-- none` for an empty result). A title that starts with `-- `
 * or `\` is escaped with one leading `\`, so a title can never read as a note
 * (the host strips one backslash from every item line). Each line is cut to
 * ≤ 120 chars as a whole, title first, never the status.
 */
export const BRIEF_MAX = 120;

const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, Math.max(n - 1, 0)).trimEnd()}…` : s);

/** Prefix one `\` to a title that would otherwise read as a note (or lose a backslash to the host). */
export const escapeTitle = (t: string): string => (t.startsWith('-- ') || t.startsWith('\\') ? `\\${t}` : t);

export function briefLine(title: string | undefined, date: string | undefined, status: string): string {
  const t = escapeTitle((title ?? '').replace(/\s+/g, ' ').trim() || 'Untitled');
  const when = (date ?? 'no date').replace(/\s+/g, ' ').trim() || 'no date';
  const tail = ` — ${when} — ${status}`;
  return `${cut(t, Math.max(BRIEF_MAX - tail.length, 1))}${tail}`.slice(0, BRIEF_MAX);
}
