// BGA's wiki (en.doc.boardgamearena.com) holds a rules page per game,
// `Gamehelp<game>`, and often a strategy page, `Tips <game>`. Its MediaWiki
// API serves them as wikitext; wikiToText makes that readable plain text
// (markdown headings), without trying to render every construct.

import { decodeHtmlEntities } from '@chrischall/mcp-utils/scrape';

export interface WikiSection {
  title: string;
  level: number;
}

/** Replace innermost `{{…}}` templates with their last positional parameter until none are left. */
function flattenTemplates(s: string): string {
  for (let i = 0; i < 20 && s.includes('{{'); i++) {
    const next = s.replace(/\{\{([^{}]*)\}\}/g, (_m, body: string) => {
      const parts = body.split('|').slice(1);
      const positional = parts.filter((p) => !/^\s*[\w-]+\s*=/.test(p));
      return (positional.at(-1) ?? '').trim();
    });
    if (next === s) break;
    s = next;
  }
  return s;
}

// Every repeated class below also stops at the character its pattern opens with (`[`, `<`): a scan
// from one opener then never runs through the next, so a line of thousands of unclosed openers
// stays linear instead of quadratic (the wiki is player-written).
function inline(s: string): string {
  return decodeHtmlEntities(
    s
      .replace(/\[\[(?:File|Image):[^[\]]*\]\]/gi, '')
      .replace(/\[\[[^[\]|]*\|([^[\]]*)\]\]/g, '$1')
      .replace(/\[\[([^[\]]*)\]\]/g, '$1')
      .replace(/\[(?:https?:)?\/\/[^\s[\]]+ ([^[\]]*)\]/g, '$1')
      .replace(/'{2,}/g, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/?[a-z][^<>]*>/gi, '')
      .replace(/&nbsp;/g, ' '),
  );
}

/** A table line's cells: `| a || b` or `! a !! b`, dropping `attr="…" |` prefixes. */
function tableCells(line: string): string {
  return line
    .slice(1)
    .split(/\|\||!!/)
    .map((c) => {
      // An `attr="…" |` prefix: an `=` before the cell's first `|` (found without a backtracking regex).
      const bar = c.indexOf('|');
      return inline(bar >= 0 && c.slice(0, bar).includes('=') ? c.slice(bar + 1) : c).trim();
    })
    .filter((c) => c.length > 0)
    .join(' | ');
}

/**
 * A heading line (`== Title ==`, levels 1-6) as `{level, title}`, parsed by counting `=` rather
 * than with a regex: overlapping `\s*` quantifiers made `==` + many spaces take minutes. The level
 * is the shorter run of `=` at either end, capped at 6, and both runs may not overlap; a level-1
 * heading is any other line that starts and ends with `=`.
 */
function heading(line: string): { level: number; title: string } | undefined {
  if (line.length < 2 || line[0] !== '=' || line[line.length - 1] !== '=') return undefined;
  let lead = 0;
  while (lead < line.length && line[lead] === '=') lead++;
  let trail = 0;
  while (trail < line.length && line[line.length - 1 - trail] === '=') trail++;
  const level = Math.min(lead, trail, 6, Math.floor(line.length / 2));
  if (level >= 2) return { level, title: line.slice(level, line.length - level).trim() };
  return { level: 1, title: line.slice(1, -1).trim() };
}

export function wikiToText(wikitext: string): { text: string; sections: WikiSection[] } {
  const sections: WikiSection[] = [];
  const out: string[] = [];
  for (const raw of flattenTemplates(wikitext).split('\n')) {
    const line = raw.trimEnd();
    const h = heading(line);
    if (h) {
      const title = inline(h.title).trim();
      sections.push({ title, level: h.level });
      out.push(`${'#'.repeat(h.level)} ${title}`);
      continue;
    }
    if (/^\{\|/.test(line) || /^\|\}/.test(line) || /^\|-/.test(line)) continue;
    if (/^\|\+/.test(line)) {
      out.push(inline(line.slice(2)).trim());
      continue;
    }
    if (/^[|!]/.test(line)) {
      const row = tableCells(line);
      if (row) out.push(row);
      continue;
    }
    out.push(inline(line));
  }
  const text = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { text, sections };
}

/** One section (case-insensitive heading match) with its subsections, from wikiToText's text. */
export function pickSection(text: string, title: string): string | undefined {
  const lines = text.split('\n');
  const want = title.trim().toLowerCase();
  const start = lines.findIndex((l) => /^#{1,6} /.test(l) && l.replace(/^#+ /, '').toLowerCase() === want);
  if (start < 0) return undefined;
  const level = /^#+/.exec(lines[start]!)![0].length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const m = /^(#{1,6}) /.exec(lines[i]!);
    if (m && m[1]!.length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n').trim();
}
