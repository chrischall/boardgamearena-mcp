// bga_game_rules — what a model needs to know before playing a game it has
// no typed tools for: the game's catalogue entry (description, ratings,
// tie-breaker, the most-liked rulebooks and videos: gamelist/gameDetails), the
// settings of this table (its options with their descriptions, as the table
// page lists them) and BGA's wiki pages for the game, `Gamehelp<game>` (the
// rules summary the game panel shows) and `Tips <game>` (strategy), as text.
// Read-only. The wiki is community-written, so all of it is untrusted data.

import { McpToolError } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { phpAssoc, type BgaClient } from '../client.js';
import { getTableRecord } from '../tables.js';
import { bgaResult, untrustedDescription } from '../view.js';
import { pickSection, wikiToText, type WikiSection } from '../wiki.js';
import { bgaMeta } from './hints.js';
import { readAnnotations } from './common.js';
import { asRec, str } from './moves.js';

const GAME = /^[a-z0-9_]{1,64}$/;
const WIKI_PAGE = 'https://en.doc.boardgamearena.com/';

/** Options the framework adds to every game (speed, time limits, playing hours…), except the game mode. */
const isFrameworkOption = (id: string) => Number(id) >= 200 && id !== '201';

interface Page {
  source: string;
  sections: WikiSection[];
  text: string;
}

interface Link {
  label: string;
  url: string;
  lang?: string;
  format?: string;
  likes?: number;
}

/** Whether an option applies at this table: every `displaycondition` on the other options' values holds. */
function applies(o: Record<string, unknown>, all: Record<string, unknown>): boolean {
  for (const c of Object.values(phpAssoc(o.displaycondition)).map(asRec)) {
    const other = str(asRec(all[String(c.id)]).value);
    const listed = (Array.isArray(c.value) ? c.value : [c.value]).map(String);
    if (other === undefined) continue;
    if (c.type === 'otheroption' && !listed.includes(other)) return false;
    if (c.type === 'otheroptionisnot' && listed.includes(other)) return false;
  }
  return true;
}

/**
 * The options of this table as the table page lists them: name, chosen value, its description. Options
 * that do not apply here (their display condition fails, e.g. championship settings outside a
 * championship) are left out, as on the page.
 */
export function tableOptions(rec: Record<string, unknown>): Array<{ option: string; value: string; description?: string }> {
  const out: Array<{ option: string; value: string; description?: string }> = [];
  const all = phpAssoc(rec.options);
  for (const [id, raw] of Object.entries(all)) {
    if (isFrameworkOption(id)) continue;
    const o = asRec(raw);
    if (!applies(o, all)) continue;
    const name = str(o.name);
    const value = str(o.value);
    if (!name || value === undefined) continue;
    const v = asRec(phpAssoc(o.values)[value]);
    const label = str(v.name);
    if (!label) continue;
    const description = str(v.description);
    out.push({ option: name, value: label, ...(description ? { description } : {}) });
  }
  return out;
}

function topLinks(links: unknown, type: string, n: number): Link[] {
  const all = Object.values(phpAssoc(links)).map(asRec);
  return all
    .filter((l) => l.type === type && (l.lang === 'en' || l.lang === undefined) && typeof l.url === 'string')
    .sort((a, b) => Number(b.thumb ?? 0) - Number(a.thumb ?? 0))
    .slice(0, n)
    .map((l) => ({
      label: (str(l.label) ?? '').replace(/&amp;/g, '&'),
      url: String(l.url),
      ...(str(l.format) ? { format: str(l.format) } : {}),
      likes: Number(l.thumb ?? 0),
    }));
}

function cut(text: string, max: number): { text: string; truncated?: true } {
  return text.length <= max ? { text } : { text: text.slice(0, max), truncated: true };
}

export function registerGameRulesTool(server: McpServer, client: BgaClient): void {
  const cache = new Map<
    string,
    { details: Record<string, unknown>; rules?: Page; tips?: Page; rulesUnavailable?: string; tipsUnavailable?: string }
  >();

  /** A wiki page's text, or why it could not be read: a wiki outage must not cost BGA's own details. */
  const readWiki = (title: string): Promise<{ text?: string; failed?: string }> =>
    client.wikiPage(title).then(
      (text) => ({ text }),
      (e: unknown) => ({ failed: `The BGA wiki could not be read: ${e instanceof Error ? e.message : String(e)}` }),
    );

  const load = async (game: string) => {
    const hit = cache.get(game);
    if (hit) return hit;
    const [details, rulesWiki, tipsWiki] = await Promise.all([
      client.bgaGet<Record<string, unknown>>('/gamelist/gamelist/gameDetails.html', { game }),
      readWiki(`Gamehelp${game}`),
      readWiki(`Tips ${game}`),
    ]);
    const page = (title: string, wikitext: string | undefined): Page | undefined => {
      if (wikitext === undefined) return undefined;
      const { text, sections } = wikiToText(wikitext);
      return { source: WIKI_PAGE + encodeURIComponent(title.replace(/ /g, '_')), sections, text };
    };
    const entry = {
      details: asRec(details),
      rules: page(`Gamehelp${game}`, rulesWiki.text),
      tips: page(`Tips ${game}`, tipsWiki.text),
      ...(rulesWiki.failed ? { rulesUnavailable: rulesWiki.failed } : {}),
      ...(tipsWiki.failed ? { tipsUnavailable: tipsWiki.failed } : {}),
    };
    // A failed wiki read is not cached: the next call tries the wiki again.
    if (rulesWiki.failed || tipsWiki.failed) return entry;
    if (cache.size >= 16) cache.delete(cache.keys().next().value!);
    cache.set(game, entry);
    return entry;
  };

  server.registerTool(
    'bga_game_rules',
    {
      title: 'Game rules and tips',
      description: untrustedDescription(
        'Learn a Board Game Arena game before playing it: what it is about, its ratings (complexity, strategy, ' +
          'luck, interaction) and tie-breaker, the settings of this table (each option with what it means — ' +
          'they change the rules), the rules summary and the strategy tips from the BGA wiki as text, and the ' +
          'most-liked rulebooks and how-to-play videos. Give table_id (adds that table\'s settings) or game (the ' +
          'BGA game name, e.g. heat). Use section to read one part of the rules; the sections are listed. ' +
          'Read-only. The wiki is written by players and may lag the game: the game state and BGA\'s refusals win.',
      ),
      annotations: readAnnotations('Game rules and tips'),
      _meta: bgaMeta('lookup', { aliases: ['game rules', 'how to play', 'strategy tips', 'rules summary'] }),
      inputSchema: z.object({
        table_id: z.coerce.number().int().positive().optional().describe('A table: its game, plus its settings.'),
        game: z.string().regex(GAME).optional().describe('A BGA game name (as in its URL), e.g. heat, sechsnimmt.'),
        section: z.string().max(100).optional().describe('One section of the rules (and tips) by heading, e.g. "Turn Steps".'),
        max_chars: z.coerce.number().int().min(1000).max(100_000).optional().describe('Longest text returned per page (default 20000).'),
      }),
    },
    async ({ table_id, game, section, max_chars }) => {
      let name = game;
      let rec: Record<string, unknown> | undefined;
      if (table_id !== undefined) {
        rec = await getTableRecord(client, table_id);
        name = str(rec.game_name) ?? name;
      }
      if (!name || !GAME.test(name)) {
        throw new McpToolError('Give a table_id or a game name.', { hint: 'e.g. {"game": "heat"}, or a table id from bga_list_tables.' });
      }
      const { details, rules, tips, rulesUnavailable, tipsUnavailable } = await load(name);
      const max = max_chars ?? 20_000;
      const meta = Object.fromEntries(
        Object.values(phpAssoc(details.metadata))
          .map(asRec)
          .map((m) => [String(m.type), m.value]),
      );
      const about = Object.values(phpAssoc(meta.description))
        .map((p) => str(asRec(p).text))
        .filter(Boolean)
        .join('\n');
      const ratings = Object.fromEntries(
        (
          [
            ['complexity', 'complexity'],
            ['strategy', 'strategy'],
            ['luck', 'luck'],
            ['interaction', 'diplomacy'],
          ] as const
        )
          .filter(([, k]) => typeof meta[k] === 'number')
          .map(([label, k]) => [label, meta[k] as number]),
      );
      const view = (p: Page | undefined) => {
        if (!p) return null;
        const picked = section ? pickSection(p.text, section) : p.text;
        return {
          source: p.source,
          sections: p.sections,
          ...(section && picked === undefined ? { text: '', note: `No section "${section}"; see sections.` } : cut(picked ?? '', max)),
        };
      };
      return bgaResult({
        game: name,
        name: str(details.game_name) ?? name,
        ...(about ? { about } : {}),
        ratings,
        ...(str(details.tie_breaker_description) ? { tie_breaker: str(details.tie_breaker_description) } : {}),
        ...(Array.isArray(details.players) ? { players: details.players, suggested_players: details.suggest_player_number } : {}),
        ...(rec ? { table_options: tableOptions(rec) } : {}),
        rules: view(rules),
        ...(rulesUnavailable ? { rules_unavailable: rulesUnavailable } : {}),
        tips: view(tips),
        ...(tipsUnavailable ? { tips_unavailable: tipsUnavailable } : {}),
        rulebooks: topLinks(details.links, 'rules', 5),
        videos: topLinks(details.links, 'video', 3),
        caveat:
          'rules and tips come from the BGA wiki, written by players: they may lag the game and some games have ' +
          'neither. The table settings decide which rules apply. Links are as players posted them.',
      });
    },
  );
}
