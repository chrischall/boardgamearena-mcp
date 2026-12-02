// Getting into a game: find open tables, create one, join, start, accept the start, leave.
//
// Wire facts, from BGA's own site code (svelte main bundle + ly_metasite.js, read
// 2026-12-02). Verified live 2026-12-02: find, create (all its steps), open, start, leave and
// join. Only accept is not yet seen to succeed (it keeps TABLE_CAVEAT in its preview):
// - games: every page embeds `"game_list":[{id, name, display_name_en, premium, …}]`
//   (1472 games on an anonymous /account page); createnew wants the numeric id.
// - open tables: GET tablemanager/tablemanager/tableinfos.html?status=open&games=<id>
//   (the lobby's loadTables("open", gameId)).
// - create: table/table/createnew.html {game, gamemode: realtime|async, forceManual: true,
//   is_meeting: false} → data.table (the new table id).
// - speed: table/table/changeoption.html {table, id: 200, value} — option 200 decides
//   realtime vs turn-based (values < 10 realtime, e.g. 1 Normal speed; >= 10 turn-based,
//   e.g. 15 = 2 moves a day, the lobby's turn-based default). createnew's `gamemode` alone
//   does NOT: live 2026-12-02 a `gamemode=realtime` table came out `asyncinit`, and
//   setting 200 = 1 turned it `init` (realtime). Set it BEFORE 201: changing 200 reset
//   201 to 0 (Normal), and setting 201 = 1 on a realtime table moved 200 to 9 ("No time
//   limit • with friends only"). 9 is still realtime, so the create read-back does not call
//   it a mismatch; a read-back whose game mode (isRanked) or speed class (< 10 realtime,
//   >= 10 turn-based) differs from the request is reported `partial`, pointing at a leave.
// - game mode: table/table/changeoption.html {table, id: 201, value} — option 201 is
//   "Game mode" (0 Normal = ranked, 1 Friendly). See isRanked (src/tables.ts).
// - hot seat: table/table/invitePlayer.html {table, player: -1, hotseat: <name>}.
// - open to others: table/table/openTableNow.html {table} (a new table is not joinable until opened).
// - join: table/table/joingame.html {table}.
// - start: table/table/startgame.html {table, autostart: true} (the lobby's default).
// - accept a realtime start: table/table/acceptGameStart.html {table}.
// - leave: table/table/quitgame.html {table, neutralized: true}.
// Each is an ajaxcall like a game action, sent as a GET with the token headers.
//
// Confirm previews and write results carry no other player's free text (names, a table's
// group name, BGA's raw answer objects): previews go to the confirm step outside the
// untrusted envelope. bga_find_tables, a read that returns through bgaResult's untrusted
// envelope, keeps names.

import {
  McpToolError,
  confirmTokenParam,
  confirmWrite,
  minifiedResult,
  toolAnnotations,
  unknownOutcomeReason,
  writeOrUnknown,
} from '@chrischall/mcp-utils';
import { extractJsonAfterMarker } from '@chrischall/mcp-utils/scrape';
import type { McpServer, ServerContext } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { phpAssoc, type BgaClient, type QueryValue } from '../client.js';
import { getTableRecord, isRanked, projectTable } from '../tables.js';
import { canPlayPremium, getAccount } from '../account.js';
import { RANKED_WARNING, bgaResult, untrustedDescription } from '../view.js';
import { bgaMeta } from './hints.js';
import { readAnnotations, tableIdArg } from './common.js';
import { GATE, asRec, rankedNote, str } from './moves.js';

type Rec = Record<string, unknown>;

export const GAME_MODE_OPTION = '201';
export const SPEED_OPTION = '200';
/** Option 200 values: realtime Normal speed, and the lobby's turn-based default (2 moves a day). */
export const SPEED = { realtime: 1, async: 15 } as const;
export const HOTSEAT_PLAYER = -1;

/**
 * Said in the preview of a table request not yet seen to SUCCEED live. Verified live 2026-12-02:
 * create (createnew, changeoption 200 and 201, invitePlayer hot seat, openTableNow), start, leave,
 * and join (a stranger's open realtime table, left again before it started). Accept was only seen
 * refused (no start pending: a service error); succeeding needs a real start at a joined table.
 */
export const TABLE_CAVEAT =
  'This request comes from Board Game Arena\'s own site code and has not yet been seen to succeed live from ' +
  'this server: check the table on the site after.';

const TABLE_DERIVED =
  'The request comes from BGA\'s own site code and has not yet been seen to succeed live: check the table on the site after.';

// ---------------------------------------------------------------------------
// Games

export interface GameEntry {
  id: string;
  name: string;
  display_name?: string;
  premium?: boolean;
}

/** The game catalogue every BGA page embeds as `"game_list":[…]`. Empty when the page has none. */
export function parseGameList(html: string): GameEntry[] {
  const raw = extractJsonAfterMarker(html, '"game_list":');
  if (!Array.isArray(raw)) return [];
  return raw
    .map(asRec)
    .filter((g) => str(g.id) !== undefined && typeof g.name === 'string')
    .map((g) => ({
      id: str(g.id)!,
      name: g.name as string,
      ...(typeof g.display_name_en === 'string' ? { display_name: g.display_name_en } : {}),
      ...(typeof g.premium === 'boolean' ? { premium: g.premium } : {}),
    }));
}

/** Pages that carry the catalogue, tried in order. */
const CATALOGUE_PAGES = ['/gameinprogress', '/account'];


/** How long a parsed catalogue is reused before the page is read again. */
export const CATALOGUE_TTL_MS = 60 * 60 * 1000;

/**
 * The game catalogue, read from the first page that carries one and kept for {@link CATALOGUE_TTL_MS}
 * (a ~1,500-game list that changes when BGA adds a game). Concurrent callers share one read; an
 * empty or failed read is not kept.
 */
export function catalogueOf(client: BgaClient, ttlMs = CATALOGUE_TTL_MS): () => Promise<GameEntry[]> {
  let cached: { at: number; list: Promise<GameEntry[]> } | undefined;
  const read = async () => {
    let list: GameEntry[] = [];
    for (const page of CATALOGUE_PAGES) {
      list = parseGameList(await client.pageGet(page));
      if (list.length > 0) break;
    }
    return list;
  };
  return () => {
    if (cached && Date.now() - cached.at < ttlMs) return cached.list;
    const entry = { at: Date.now(), list: read() };
    cached = entry;
    entry.list.then(
      (l) => {
        if (l.length === 0 && cached === entry) cached = undefined;
      },
      () => {
        if (cached === entry) cached = undefined;
      },
    );
    return entry.list;
  };
}

/** A game by its BGA name (as in its URL) or numeric id. */
export async function resolveGame(catalogue: () => Promise<GameEntry[]>, game: string): Promise<GameEntry> {
  const g = game.trim().toLowerCase();
  const list = await catalogue();
  const hit = /^\d+$/.test(g) ? list.find((e) => e.id === g) : list.find((e) => e.name === g);
  if (hit) return hit;
  if (/^\d+$/.test(g)) return { id: g, name: g };
  const near = list
    .filter((e) => e.name.includes(g) || (e.display_name ?? '').toLowerCase().includes(g))
    .slice(0, 8)
    .map((e) => `${e.name} (${e.display_name ?? e.name})`);
  throw new McpToolError(`Board Game Arena has no game named "${game}".`, {
    hint: near.length > 0 ? `Did you mean: ${near.join(', ')}?` : 'Use the name in the game\'s URL, e.g. cantstop, or its numeric id.',
  });
}

// ---------------------------------------------------------------------------
// The gate

interface TableWrite {
  tool: string;
  summary: string;
  account: string;
  target: string;
  revision: string | null;
  /** The requests sent, in order, for the preview and the token. */
  requests: Array<{ path: string; query: Record<string, QueryValue> }>;
  preview: Rec;
  args: Rec;
  confirmToken: string | undefined;
  /** The request has not yet been seen to succeed live. */
  unverified?: boolean;
}

async function gate(ctx: ServerContext, w: TableWrite) {
  return confirmWrite(ctx, {
    tool: w.tool,
    action: `bga.table.${w.tool.replace(/^bga_/, '')}`,
    summary: w.summary,
    account: w.account,
    target: w.target,
    revision: w.revision,
    request: { method: 'GET', path: w.requests[0]!.path, query: { steps: JSON.stringify(w.requests) } },
    preview: { ...w.preview, ...(w.unverified ? { caveat: TABLE_CAVEAT } : {}) },
    args: w.args,
    confirmToken: w.confirmToken,
  });
}

/** Send one table request; a request BGA never answered is reported as unknown, not as failed. */
async function sendOne(client: BgaClient, path: string, query: Record<string, QueryValue>, what: string, tableId?: string) {
  const sent = await writeOrUnknown(
    () => client.bgaAction<unknown>(path, query),
    (err) =>
      minifiedResult({
        status: 'unknown',
        ...(tableId ? { table_id: tableId } : {}),
        step: what,
        warning:
          `Board Game Arena did not confirm "${what}" (${unknownOutcomeReason(err)}), so it may already have happened. ` +
          `Check with ${CHECK_TABLES} or bga_get_table before trying again; do not resend blindly.`,
      }),
  );
  return sent;
}

/** The read that sees a table that has not started (status=play alone may not). */
const CHECK_TABLES = 'bga_list_tables {"include_open": true}';

/** BGA's answer to a write, only when it is a scalar (a string is truncated): an object may carry other players' text. */
export function scalarAnswer(v: unknown): { bga_answer?: string | number | boolean } {
  if (typeof v === 'string') return { bga_answer: v.length > 200 ? `${v.slice(0, 199)}…` : v };
  if (typeof v === 'number' || typeof v === 'boolean') return { bga_answer: v };
  return {};
}

const writeAnnotations = (title: string, destructive: boolean) =>
  toolAnnotations({ title, readOnly: false, destructive, idempotent: false, openWorld: true });

/** A game's short name as BGA serves it, or undefined for anything else. */
const gameName = (v: unknown): string | undefined => {
  const s = str(v);
  return s !== undefined && /^[A-Za-z0-9_]{1,40}$/.test(s) ? s : undefined;
};

/**
 * A table as a confirm preview or write result shows it: ids, seat counts, ranked flag, status,
 * speed and restriction kinds. No player names and no group name: this goes to the confirm step
 * outside the untrusted envelope, so other players' free text stays out.
 */
export function safeTableView(rec: Rec, me: string): Rec {
  const ranked = isRanked(rec);
  const seats = phpAssoc(rec.players);
  const speed = optionValue(rec, SPEED_OPTION);
  return {
    id: str(rec.id),
    game: gameName(rec.game_name),
    game_id: str(rec.game_id),
    status: str(rec.status),
    ranked: ranked ?? 'unknown',
    ranked_note: rankedNote(ranked),
    ...(speed !== undefined ? { speed: speedLabel(speed) } : {}),
    max_player: str(rec.max_player),
    seats_taken: Object.keys(seats).length,
    you_are_seated: me in seats,
    ...restrictionsOf(rec, { groupName: false }),
  };
}

/** What a table looks like before a write, for the preview. */
async function tablePreview(client: BgaClient, tableId: number) {
  const [rec, me] = await Promise.all([getTableRecord(client, tableId), client.userId()]);
  const ranked = isRanked(rec);
  return { rec, me, ranked, view: safeTableView(rec, me) };
}

/** A table option's value: the table list sends it flat, the single-table read as {value}. */
function optionValue(rec: Rec, id: string): string | undefined {
  const raw = asRec(rec.options)[id];
  return str(raw && typeof raw === 'object' ? asRec(raw).value : raw);
}

/** Option 200's speed class: below 10 realtime (9 = no time limit, friends only), 10 and up turn-based. */
export function speedClass(v: string | undefined): 'realtime' | 'async' | undefined {
  const n = Number(v);
  if (v === undefined || !Number.isFinite(n)) return undefined;
  return n < 10 ? 'realtime' : 'async';
}

/** Where a created table's read-back differs from the request (game mode by isRanked, speed by class). */
export function createMismatches(rec: Rec, want: { ranked: boolean; mode: 'realtime' | 'async' }): string[] {
  const out: string[] = [];
  const ranked = isRanked(rec);
  if (ranked !== undefined && ranked !== want.ranked) {
    out.push(
      want.ranked
        ? 'it reads back as Friendly (not ranked), though Normal (ranked) mode was asked for'
        : 'it reads back as ranked (Normal mode), though Friendly mode was asked for',
    );
  }
  const speed = optionValue(rec, SPEED_OPTION);
  const cls = speedClass(speed);
  if (cls !== undefined && cls !== want.mode) {
    out.push(
      `its speed reads back as ${speedLabel(speed!)}, though ${want.mode === 'realtime' ? 'realtime' : 'turn-based'} was asked for`,
    );
  }
  return out;
}

const fill = (log: string, args: Rec) => log.replace(/\$\{(\w+)\}/g, (_, k: string) => str(args[k]) ?? k);
const plain = (html: string) =>
  html.replace(/<[^>]*>/g, '').replace(/&ge;/g, '≥').replace(/&le;/g, '≤').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

/**
 * Who a table admits beyond its free seats, from the lobby record (live 2026-12-02): `level_filter`
 * {log: "${up} and above", args: {up: "Strong players"}} ({log: ""} = anyone), `reputation_filter`
 * as an HTML snippet ("☯ &ge; 85%"), and `filter_group_name` for a group-only table. A join outside
 * them is refused ("Your category: Average players. This table is restricted to: …").
 */
export function restrictionsOf(rec: Rec, o: { groupName?: boolean } = {}): { restrictions?: string[] } {
  const out: string[] = [];
  const lf = asRec(rec.level_filter);
  const lfText = typeof lf.log === 'string' && lf.log ? fill(lf.log, asRec(lf.args)) : '';
  if (lfText) out.push(`level: ${lfText}`);
  if (typeof rec.reputation_filter === 'string' && plain(rec.reputation_filter)) out.push(`reputation: ${plain(rec.reputation_filter)}`);
  const group = str(rec.filter_group_name);
  // The group's name is free text its creator chose: kept only where the answer is untrusted-wrapped.
  if (group) out.push(o.groupName === false ? 'group only' : `group only: ${group}`);
  return out.length > 0 ? { restrictions: out } : {};
}

/** Option 200 as words (the values BGA's Can't Stop options listed live, 2026-12-02). */
export function speedLabel(v: string): string {
  const n = Number(v);
  const named: Record<number, string> = {
    0: 'realtime, fast',
    1: 'realtime, normal speed',
    2: 'realtime, slow',
    5: 'realtime, fixed time limit',
    9: 'realtime, no time limit (friends only)',
  };
  if (named[n]) return named[n]!;
  return Number.isFinite(n) && n >= 10 ? `turn-based (option 200 = ${v})` : `option 200 = ${v}`;
}

/** What a create preview says about a premium game, by BGA's lobby rule (premium, or the game in your access list). */
function premiumNote(access: boolean | undefined): Rec {
  if (access === true) return {};
  if (access === false) {
    return {
      premium_warning:
        'A premium game, and this account is not premium (nor has it been given this game): Board Game Arena ' +
        'will refuse to create the table. bga_whoami shows the account.',
    };
  }
  return { premium_note: 'A premium game: creating its table needs a premium account (bga_whoami could not tell).' };
}

// ---------------------------------------------------------------------------
// Tools

export function registerTableSetupTools(server: McpServer, client: BgaClient): void {
  const catalogue = catalogueOf(client);
  server.registerTool(
    'bga_find_tables',
    {
      title: 'Find open tables',
      description: untrustedDescription(
        'Find Board Game Arena tables of one game that are open for players to join: each with its id, players, ' +
          'seats, whether it is ranked, its speed, who it admits (restrictions: level, reputation, group — BGA refuses a join ' +
          'outside them) and its page. Give the game\'s BGA name (as in its URL, e.g. cantstop) or ' +
          `numeric id. Join one with bga_join_table, or make your own with bga_create_table. ${RANKED_WARNING} Read-only.`,
      ),
      annotations: readAnnotations('Find open tables'),
      _meta: bgaMeta('lookup', { aliases: ['find a game', 'open tables', 'tables to join', 'who is playing'] }),
      inputSchema: z.object({
        game: z.string().min(1).max(40).describe('The game: its BGA name (e.g. cantstop, heat) or numeric id.'),
        limit: z.coerce.number().int().min(1).max(50).optional().describe('Most tables returned (default 20).'),
      }),
    },
    async ({ game, limit }) => {
      const g = await resolveGame(catalogue, game);
      const [data, me] = await Promise.all([
        client.bgaGet<Rec>('tablemanager/tablemanager/tableinfos.html', { status: 'open', games: g.id }),
        client.userId(),
      ]);
      const byId = phpAssoc(asRec(data).tables);
      const recs = Object.entries(byId).map(([id, t]) => ({ id, ...asRec(t) }) as Rec);
      // A tournament's tables are seated by the tournament, not joined from the lobby (live: status tournamentopen).
      const tournament = recs.filter((r) => /^tournament/.test(str(r.status) ?? ''));
      const all = recs
        .filter((r) => !tournament.includes(r))
        .map((r) => {
          const speed = optionValue(r, SPEED_OPTION);
          return { ...projectTable(r, me), ...(speed !== undefined ? { speed: speedLabel(speed) } : {}), ...restrictionsOf(r) };
        });
      const max = limit ?? 20;
      return bgaResult({
        game: g.name,
        game_id: g.id,
        ...(g.premium ? { premium_game: true } : {}),
        count: all.length,
        tables: all.slice(0, max),
        ...(all.length > max ? { more: all.length - max } : {}),
        ...(tournament.length > 0 ? { tournament_tables_left_out: tournament.length } : {}),
        next: all.length > 0 ? 'Join one with bga_join_table, or create your own with bga_create_table.' : 'None open: create one with bga_create_table.',
      });
    },
  );

  server.registerTool(
    'bga_create_table',
    {
      title: 'Create a game table',
      description:
        'Create a new Board Game Arena table for a game. By default it is in Friendly mode (game option 201 = 1: no ' +
        'ranking) and opened for other players to join. hotseat_players adds players you play yourself from the same ' +
        'device (BGA\'s hot seat) — a hot-seat game is not opened to others unless open is true. mode realtime ' +
        '(default) or async (turn-based). Start it with bga_start_table once the seats you want are filled. ' +
        `Set ranked true only for a game you will play yourself. ${RANKED_WARNING} ${GATE}`,
      annotations: writeAnnotations('Create a game table', false),
      _meta: bgaMeta('change', { aliases: ['create a game', 'new table', 'start a new game', 'host a game'] }),
      inputSchema: z.object({
        game: z.string().min(1).max(40).describe('The game: its BGA name (e.g. cantstop) or numeric id.'),
        mode: z.enum(['realtime', 'async']).default('realtime').describe('realtime (default) or async (turn-based).'),
        ranked: z.boolean().default(false).describe('false (default): Friendly mode, no ranking. true: Normal (ranked) mode.'),
        hotseat_players: z
          .array(z.string().trim().min(1).max(16))
          .max(7)
          .default([])
          .describe('Names of hot-seat players you play yourself on this device (max 16 characters each).'),
        open: z.boolean().optional().describe('Open the table for other players to join (default: true unless hot-seat players are given).'),
        confirmToken: confirmTokenParam,
      }),
    },
    async ({ game, mode, ranked, hotseat_players, open, confirmToken }, ctx) => {
      const g = await resolveGame(catalogue, game);
      const [me, account] = await Promise.all([
        client.userId(),
        // Only for a premium game's check: a failed read leaves it unknown rather than failing the preview.
        g.premium ? getAccount(client).catch(() => undefined) : undefined,
      ]);
      const access = g.premium && account ? canPlayPremium(account, g.id) : undefined;
      const openIt = open ?? hotseat_players.length === 0;
      const steps: Array<{ path: string; query: Record<string, QueryValue> }> = [
        { path: 'table/table/createnew.html', query: { game: g.id, gamemode: mode, forceManual: true, is_meeting: false } },
        // Speed first: it is what makes the table realtime or turn-based, and changing it resets the game mode.
        { path: 'table/table/changeoption.html', query: { table: '<new table>', id: SPEED_OPTION, value: SPEED[mode] } },
        { path: 'table/table/changeoption.html', query: { table: '<new table>', id: GAME_MODE_OPTION, value: ranked ? 0 : 1 } },
        ...hotseat_players.map((name) => ({
          path: 'table/table/invitePlayer.html',
          query: { table: '<new table>', player: HOTSEAT_PLAYER, hotseat: name } as Record<string, QueryValue>,
        })),
        ...(openIt ? [{ path: 'table/table/openTableNow.html', query: { table: '<new table>' } as Record<string, QueryValue> }] : []),
      ];
      const gated = await gate(ctx, {
        tool: 'bga_create_table',
        summary: `Create a ${ranked ? 'RANKED' : 'friendly'} ${mode} ${g.display_name ?? g.name} table` +
          (hotseat_players.length ? ` with hot-seat players ${hotseat_players.join(', ')}` : ''),
        account: `user ${me}`,
        target: `game ${g.id}`,
        revision: null,
        requests: steps,
        preview: {
          game: g.name,
          game_id: g.id,
          ...(g.premium ? { premium_game: true, ...premiumNote(access) } : {}),
          mode,
          game_mode: ranked ? 'Normal (ranked)' : 'Friendly (no ranking)',
          ranked,
          ranked_note: rankedNote(ranked),
          hotseat_players,
          opened_to_others: openIt,
        },
        args: { game, mode, ranked, hotseat_players, open },
        confirmToken,
      });
      if (gated) return gated;

      const created = await sendOne(client, steps[0]!.path, steps[0]!.query, 'create the table');
      if (!created.ok) return created.result;
      const tableId = str(asRec(created.value).table);
      if (!tableId) {
        return minifiedResult({
          status: 'unknown',
          step: 'create the table',
          warning:
            'Board Game Arena accepted the request but its answer names no table id, so a table may exist. ' +
            `Check ${CHECK_TABLES} or the site's lobby before trying again.`,
          ...scalarAnswer(created.value),
        });
      }
      const done: string[] = ['created'];
      const rest = steps.slice(1).map((s) => ({ ...s, query: { ...s.query, table: tableId } }));
      for (const s of rest) {
        const what = s.path.includes('changeoption')
          ? (s.query as Record<string, QueryValue>).id === SPEED_OPTION
            ? `set ${mode === 'realtime' ? 'realtime' : 'turn-based'} speed`
            : `set ${ranked ? 'Normal (ranked)' : 'Friendly'} mode`
          : s.path.includes('invitePlayer')
            ? `add hot-seat player ${String((s.query as Record<string, QueryValue>).hotseat)}`
            : 'open the table to other players';
        try {
          const r = await sendOne(client, s.path, s.query, what, tableId);
          if (!r.ok) return r.result;
          done.push(what);
        } catch (e) {
          return minifiedResult({
            status: 'partial',
            table_id: tableId,
            done,
            failed: what,
            error: e instanceof Error ? e.message : String(e),
            next: 'The table exists. Fix it on the site, or drop it with bga_leave_table.',
          });
        }
      }
      let after: Awaited<ReturnType<typeof tablePreview>> | undefined;
      try {
        after = await tablePreview(client, Number(tableId));
      } catch {
        after = undefined;
      }
      const status = after ? str(after.rec.status) : undefined;
      const started = status === 'play' || status === 'asyncplay';
      const speed = after ? optionValue(after.rec, SPEED_OPTION) : undefined;
      // Options 200 and 201 reset each other (live): a table that is not what was asked for is not "created".
      const mismatches = after ? createMismatches(after.rec, { ranked, mode }) : [];
      return minifiedResult({
        status: mismatches.length > 0 ? 'partial' : 'created',
        table_id: tableId,
        done,
        ...(mismatches.length > 0
          ? {
              warning:
                `The table was made, but ${mismatches.join('; and ')}. Fix it on the table page, or drop it with ` +
                `bga_leave_table {"table_id": ${tableId}} before anyone joins.`,
            }
          : {}),
        ...(after ? { table: after.view } : {}),
        ...(speed !== undefined ? { speed: speedLabel(speed) } : {}),
        page: `https://boardgamearena.com/table?table=${tableId}`,
        next: started
          ? 'The game has already started (every seat is filled): wait for your turn with bga_wait_for_turn.'
          : hotseat_players.length > 0 && !openIt
            ? 'Start it with bga_start_table.'
            : 'Wait for players to join (bga_get_table shows the seats), then start it with bga_start_table.',
      });
    },
  );

  const simple = (o: {
    name: string;
    title: string;
    description: string;
    aliases: string[];
    destructive: boolean;
    /** Seen to succeed live. */
    verified: boolean;
    path: string;
    extra: Record<string, QueryValue>;
    verb: string;
    next: string;
    warn?: (rec: Rec, me: string) => string | undefined;
    /** Re-read the table after sending and check the user is (true) or is not (false) seated. */
    expectSeated?: boolean;
  }) =>
    server.registerTool(
      o.name,
      {
        title: o.title,
        description: `${o.description}${o.verified ? '' : ` ${TABLE_DERIVED}`} ${RANKED_WARNING} ${GATE}`,
        annotations: writeAnnotations(o.title, o.destructive),
        _meta: bgaMeta('change', { aliases: o.aliases }),
        inputSchema: z.object({ table_id: tableIdArg, confirmToken: confirmTokenParam }),
      },
      async ({ table_id, confirmToken }, ctx) => {
        const p = await tablePreview(client, table_id);
        const query = { table: String(table_id), ...o.extra };
        const warning = o.warn?.(p.rec, p.me);
        const gated = await gate(ctx, {
          tool: o.name,
          summary: `${o.verb} ${gameName(p.rec.game_name) ?? 'game'} table ${table_id}`,
          account: `user ${p.me}`,
          target: String(table_id),
          revision: str(p.rec.status) ?? null,
          requests: [{ path: o.path, query }],
          preview: { table: p.view, ...(warning ? { warning } : {}) },
          args: { table_id },
          confirmToken,
          unverified: !o.verified,
        });
        if (gated) return gated;
        const r = await sendOne(client, o.path, query, o.verb.toLowerCase(), String(table_id));
        if (!r.ok) return r.result;
        // BGA answers "ok" to a leave even at a table you were not at (live 2026-12-02): read the seats back.
        let seated: boolean | undefined;
        if (o.expectSeated !== undefined) {
          try {
            seated = p.me in phpAssoc((await getTableRecord(client, table_id)).players);
          } catch {
            seated = undefined;
          }
        }
        const confirmed = seated === undefined || seated === o.expectSeated;
        return minifiedResult({
          status: confirmed ? 'sent' : 'unconfirmed',
          table_id: String(table_id),
          action: o.verb,
          ...(seated !== undefined ? { seated } : {}),
          ...(confirmed ? {} : { warning: `Board Game Arena answered, but the table shows you ${seated ? 'still seated' : 'not seated'}: check it with bga_get_table.` }),
          ...scalarAnswer(r.value),
          next: o.next,
        });
      },
    );

  simple({
    name: 'bga_join_table',
    title: 'Join a game table',
    description:
      'Join an open Board Game Arena table (an id from bga_find_tables or a table page). The preview shows the game, ' +
      'how many seats are taken (no player names), whether it is ranked and who it admits. A realtime game starts when its creator starts it; ' +
      'then accept with bga_accept_game_start. A turn-based table starts by itself when full.',
    aliases: ['join a game', 'join table', 'sit at table'],
    destructive: false,
    verified: true,
    expectSeated: true,
    path: 'table/table/joingame.html',
    extra: {},
    verb: 'Join',
    next: 'Wait for the start (bga_get_table shows the status); a realtime start needs bga_accept_game_start.',
    warn: (rec, me) => (me in phpAssoc(rec.players) ? 'You are already seated at this table.' : undefined),
  });

  simple({
    name: 'bga_start_table',
    title: 'Start a game table',
    description:
      'Start a Board Game Arena table you created, with the players seated now (hot-seat players included). Once ' +
      'started the game is on: leaving it later counts as abandoning.',
    aliases: ['start the game', 'start table', 'launch game'],
    destructive: true,
    verified: true,
    path: 'table/table/startgame.html',
    extra: { autostart: true },
    verb: 'Start',
    next: 'Wait for your turn with bga_wait_for_turn, then read it with bga_get_game_state.',
  });

  simple({
    name: 'bga_accept_game_start',
    title: 'Accept a game start',
    description:
      'Accept the start of a realtime Board Game Arena game at a table you joined, when its creator has started it ' +
      '(BGA asks every seated player to confirm). Accepting commits you to play it.',
    aliases: ['accept game start', 'ready to play', 'confirm start'],
    destructive: true,
    verified: false,
    path: 'table/table/acceptGameStart.html',
    extra: {},
    verb: 'Accept the start of',
    next: 'Wait for your turn with bga_wait_for_turn.',
  });

  simple({
    name: 'bga_leave_table',
    title: 'Leave a game table',
    description:
      'Leave a Board Game Arena table you joined or created, before its game starts (a table you created and leave ' +
      'alone is removed). Leaving a game in play is abandoning it, which BGA penalises: concede inside the game instead.',
    aliases: ['leave table', 'quit table', 'cancel table'],
    destructive: true,
    verified: true,
    expectSeated: false,
    path: 'table/table/quitgame.html',
    extra: { neutralized: true },
    verb: 'Leave',
    next: `${CHECK_TABLES} shows your remaining tables.`,
    warn: (rec, me) =>
      !(me in phpAssoc(rec.players))
        ? 'You are not seated at this table, so there is nothing to leave.'
        : ['play', 'asyncplay'].includes(str(rec.status) ?? '')
          ? 'This game is IN PLAY: leaving now abandons it, which Board Game Arena penalises (and may count as a loss).'
          : undefined,
  });
}
