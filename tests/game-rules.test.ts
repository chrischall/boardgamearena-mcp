import { afterEach, describe, expect, it } from 'vitest';
import { parseToolResult } from '@chrischall/mcp-utils/test';
import { ALL_REGISTRARS, StubTransport, harnessFor, ok } from './helpers.js';
import { createTestHarness } from '@chrischall/mcp-utils/test';
import { BgaClient } from '../src/client.js';
import { TABLE_ID, tableRecord } from './fixtures.js';

// bga_game_rules: synthetic game "racer" — its catalogue entry (gameDetails, {status, results}),
// this table's options, and wiki pages served from a stubbed en.doc.boardgamearena.com.

const TABLE_PATH = '/table/table/tableinfos.html';
const DETAILS = '/gamelist/gamelist/gameDetails.html';
const WIKI = (title: string) =>
  'https://en.doc.boardgamearena.com/api.php?action=parse&format=json&formatversion=2&redirects=1&prop=wikitext&page=' +
  encodeURIComponent(title);
const wiki = (text: string) => JSON.stringify({ parse: { title: 'x', wikitext: text } });
const MISSING = JSON.stringify({ error: { code: 'missingtitle', info: 'The page you specified does not exist.' } });

const details = {
  status: 1,
  results: {
    game_name: 'Racer',
    players: [1, 2, 3],
    suggest_player_number: 3,
    tie_breaker_description: 'Position in the last lap',
    metadata: [
      { type: 'description', value: [{ text: 'Race cars.' }, { text: 'Mind the heat.' }] },
      { type: 'complexity', value: 3 },
      { type: 'strategy', value: 4 },
      { type: 'luck', value: 2 },
      { type: 'diplomacy', value: 1 },
    ],
    links: [
      { url: 'https://example.org/rules-a.pdf', label: 'Rulebook', lang: 'en', type: 'rules', thumb: 3, format: 'pdf' },
      { url: 'https://example.org/rules-b.pdf', label: 'Advanced rules', lang: 'en', type: 'rules', thumb: 9, format: 'pdf' },
      { url: 'https://example.org/regles.pdf', label: 'Règles', lang: 'fr', type: 'rules', thumb: 50, format: 'pdf' },
      { url: 'https://example.org/v', label: 'How to play', lang: 'en', type: 'video', thumb: 7, format: 'link' },
    ],
  },
};

const rec = tableRecord({
  game_name: 'racer',
  game_id: '9999',
  options: {
    '201': { name: 'Game mode', values: [{ name: 'Normal mode' }, { name: 'Friendly mode' }], value: '1' },
    '200': { name: 'Game speed', values: { '0': { name: 'Fast' } }, value: '0' },
    '110': { name: 'Legends', values: { '0': { name: 'No legend', description: 'Only human players' }, '3': { name: 'Fill to 3 cars', description: 'Add legends up to 3 cars in total' } }, value: '3' },
    '100': { name: 'Mode', values: [{ name: 'First game' }, { name: 'Beginner', description: 'No additional module' }], value: '1' },
    // Shown only in championship mode (Mode 3): hidden here, as on the table page.
    '107': { name: 'Championship', values: [{ name: 'Season 1961' }], value: 0, displaycondition: [{ type: 'otheroption', id: 100, value: 3 }] },
    // Hidden in modes 0 and 1.
    '111': { name: 'Aggressive Legends', values: [{ name: 'Disabled' }, { name: 'Enabled' }], value: 1, displaycondition: [{ type: 'otheroptionisnot', id: 100, value: [0, 1] }] },
    // Shown unless there are no legends.
    '109': { name: 'Pro Legends', values: [{ name: 'Disabled' }], value: 0, displaycondition: [{ type: 'otheroptionisnot', id: 110, value: [0] }] },
  },
});

const RULES = "==Overview==\nRace '''fast'''.\n==Turn==\nPlay {{card|color=blue|'''4'''}} cards.\n";
const TIPS = '= Discarding =\nKeep your 1s for corners.\n';

let h: Awaited<ReturnType<typeof harnessFor>> | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

interface Out {
  game: string;
  name: string;
  about: string;
  ratings: Record<string, number>;
  tie_breaker: string;
  table_options?: Array<{ option: string; value: string; description?: string }>;
  rules?: { source: string; sections: Array<{ title: string; level: number }>; text: string; truncated?: boolean } | null;
  tips?: { source: string; text: string } | null;
  rulebooks: Array<{ label: string; url: string }>;
  videos: Array<{ label: string; url: string }>;
  caveat: string;
}

const call = async (args: Record<string, unknown>, pages: Record<string, string> = { [WIKI('Gamehelpracer')]: wiki(RULES), [WIKI('Tips racer')]: wiki(TIPS) }) => {
  h = await harnessFor({ [TABLE_PATH]: ok(rec), [DETAILS]: details }, pages);
  const res = await h.harness.callTool('bga_game_rules', args);
  return { res, out: res.isError ? undefined : parseToolResult<Out>(res) };
};

describe('bga_game_rules', () => {
  it('from a table: the game, this table\'s settings, the rules and tips as text, and the best rulebooks', async () => {
    const { out } = await call({ table_id: TABLE_ID });
    expect(out!.game).toBe('racer');
    expect(out!.name).toBe('Racer');
    expect(out!.about).toBe('Race cars.\nMind the heat.');
    expect(out!.ratings).toEqual({ complexity: 3, strategy: 4, luck: 2, interaction: 1 });
    expect(out!.tie_breaker).toBe('Position in the last lap');
    // By option id (100, 110, 201); the framework's own options (speed, time limits) are left out.
    expect(out!.table_options).toEqual([
      { option: 'Mode', value: 'Beginner', description: 'No additional module' },
      { option: 'Pro Legends', value: 'Disabled' },
      { option: 'Legends', value: 'Fill to 3 cars', description: 'Add legends up to 3 cars in total' },
      { option: 'Game mode', value: 'Friendly mode' },
    ]);
    expect(out!.rules!.text).toBe('## Overview\nRace fast.\n## Turn\nPlay 4 cards.');
    expect(out!.rules!.source).toBe('https://en.doc.boardgamearena.com/Gamehelpracer');
    expect(out!.tips!.text).toBe('# Discarding\nKeep your 1s for corners.');
    expect(out!.rulebooks.map((r) => r.label)).toEqual(['Advanced rules', 'Rulebook']);
    expect(out!.videos.map((r) => r.label)).toEqual(['How to play']);
    expect(out!.caveat).toMatch(/wiki/i);
  });

  it('by game name, without a table: no table settings, and no table read', async () => {
    const { out } = await call({ game: 'racer' });
    expect(out!.table_options).toBeUndefined();
    expect(h!.transport.apiCalls.some((c) => c.path.startsWith(TABLE_PATH))).toBe(false);
  });

  it('one section only', async () => {
    const { out } = await call({ game: 'racer', section: 'turn' });
    expect(out!.rules!.text).toBe('## Turn\nPlay 4 cards.');
    expect(out!.rules!.sections.map((s) => s.title)).toEqual(['Overview', 'Turn']);
  });

  it('a game with no wiki pages says so instead of failing', async () => {
    const { out } = await call({ game: 'racer' }, { [WIKI('Gamehelpracer')]: MISSING });
    expect(out!.rules).toBeNull();
    expect(out!.tips).toBeNull();
  });

  it('long text is cut at max_chars and marked', async () => {
    const { out } = await call({ game: 'racer', max_chars: 1000 }, { [WIKI('Gamehelpracer')]: wiki('==A==\n' + 'x'.repeat(5000)) });
    expect(out!.rules!.text.length).toBeLessThanOrEqual(1000);
    expect(out!.rules!.truncated).toBe(true);
  });

  it('needs a table or a game', async () => {
    const { res } = await call({});
    expect(res.isError).toBe(true);
  });

  describe('when the wiki fails, BGA\'s own details still come back', () => {
    const withWiki = async (wikiAnswer: () => Promise<{ status: number; body: string }>) => {
      const transport = new StubTransport({ [TABLE_PATH]: ok(rec), [DETAILS]: details });
      let wikiReads = 0;
      const codeFetch = async (url: string) => {
        if (url.startsWith('https://en.doc.boardgamearena.com/')) {
          wikiReads++;
          return wikiAnswer();
        }
        return { status: 404, body: '' };
      };
      const client = new BgaClient({ transport, codeFetch });
      const harness = await createTestHarness((s) => {
        for (const r of ALL_REGISTRARS) r(s, client);
      });
      h = { transport, client, harness, codeAsked: [] };
      return { harness, transport, reads: () => wikiReads };
    };
    type Degraded = Out & { rules_unavailable?: string; tips_unavailable?: string };

    it('a thrown fetch (wiki unreachable): details, ratings, options and rulebooks, plus rules_unavailable', async () => {
      const { harness, transport, reads } = await withWiki(async () => {
        throw new TypeError('fetch failed');
      });
      const res = await harness.callTool('bga_game_rules', { table_id: TABLE_ID });
      expect(res.isError).toBeFalsy();
      const out = parseToolResult<Degraded>(res);
      expect(out.name).toBe('Racer');
      expect(out.about).toBe('Race cars.\nMind the heat.');
      expect(out.ratings).toEqual({ complexity: 3, strategy: 4, luck: 2, interaction: 1 });
      expect(out.table_options!.length).toBeGreaterThan(0);
      expect(out.rulebooks.map((r) => r.label)).toEqual(['Advanced rules', 'Rulebook']);
      expect(out.rules).toBeNull();
      expect(out.tips).toBeNull();
      expect(out.rules_unavailable).toMatch(/fetch failed/);
      expect(out.tips_unavailable).toMatch(/fetch failed/);
      // A failed read is not cached: the next call asks the wiki again (and BGA again).
      const before = reads();
      const detailsBefore = transport.apiCalls.filter((c) => c.path.startsWith(DETAILS)).length;
      await harness.callTool('bga_game_rules', { game: 'racer' });
      expect(reads()).toBe(before + 2);
      expect(transport.apiCalls.filter((c) => c.path.startsWith(DETAILS)).length).toBe(detailsBefore + 1);
    });

    it('an HTTP 503 from the wiki: rules_unavailable names it', async () => {
      const { harness } = await withWiki(async () => ({ status: 503, body: '' }));
      const res = await harness.callTool('bga_game_rules', { game: 'racer' });
      expect(res.isError).toBeFalsy();
      const out = parseToolResult<Degraded>(res);
      expect(out.name).toBe('Racer');
      expect(out.rules).toBeNull();
      expect(out.rules_unavailable).toMatch(/503/);
      expect(out.tips_unavailable).toMatch(/503/);
    });

    it('when both wiki reads work, the entry is cached and nothing is marked unavailable', async () => {
      const { harness, reads } = await withWiki(async () => ({ status: 200, body: wiki(RULES) }));
      const out = parseToolResult<Degraded>(await harness.callTool('bga_game_rules', { game: 'racer' }));
      expect(out.rules_unavailable).toBeUndefined();
      expect(out.tips_unavailable).toBeUndefined();
      await harness.callTool('bga_game_rules', { game: 'racer' });
      expect(reads()).toBe(2);
    });
  });
});
