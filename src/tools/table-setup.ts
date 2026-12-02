// Getting into a game: find open tables, create one, join, start, accept the start, leave.
//
// Wire facts, from BGA's own site code (svelte main bundle + ly_metasite.js, read
// 2026-12-02; NOT yet seen to work live from this server — every preview says so):
// - games: every page embeds `"game_list":[{id, name, display_name_en, premium, …}]`
//   (1472 games on an anonymous /account page); createnew wants the numeric id.
// - open tables: GET tablemanager/tablemanager/tableinfos.html?status=open&games=<id>
//   (the lobby's loadTables("open", gameId)).
// - create: table/table/createnew.html {game, gamemode: realtime|async, forceManual: true,
//   is_meeting: false} → data.table (the new table id).
// - game mode: table/table/changeoption.html {table, id: 201, value} — option 201 is
//   "Game mode" (0 Normal = ranked, 1 Friendly). See isRanked (src/tables.ts).
// - hot seat: table/table/invitePlayer.html {table, player: -1, hotseat: <name>}.
// - open to others: table/table/openTableNow.html {table} (a new table is not joinable until opened).
// - join: table/table/joingame.html {table}.
// - start: table/table/startgame.html {table, autostart: true} (the lobby's default).
// - accept a realtime start: table/table/acceptGameStart.html {table}.
// - leave: table/table/quitgame.html {table, neutralized: true}.
// Each is an ajaxcall like a game action, sent as a GET with the token headers.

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
import { RANKED_WARNING, bgaResult, untrustedDescription } from '../view.js';
import { bgaMeta } from './hints.js';
import { readAnnotations, tableIdArg } from './common.js';
import { GATE, asRec, rankedNote, str } from './moves.js';

type Rec = Record<string, unknown>;

export const GAME_MODE_OPTION = '201';
export const HOTSEAT_PLAYER = -1;

/** Said in every table preview until the endpoints have been seen to work live. */
export const TABLE_CAVEAT =
  'These table requests come from Board Game Arena\'s own site code and had not yet been seen to work live from ' +
  'this server when it was written: check the table on the site after.';

const TABLE_DERIVED =
  'The requests come from BGA\'s own site code and are NOT yet live-verified: check the table on the site after.';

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


/** A game by its BGA name (as in its URL) or numeric id. */
export async function resolveGame(client: BgaClient, game: string): Promise<GameEntry> {
  const g = game.trim().toLowerCase();
  let list: GameEntry[] = [];
  for (const page of CATALOGUE_PAGES) {
    list = parseGameList(await client.pageGet(page));
    if (list.length > 0) break;
  }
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
    preview: { ...w.preview, caveat: TABLE_CAVEAT },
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
          'Check with bga_list_tables or bga_get_table before trying again; do not resend blindly.',
      }),
  );
  return sent;
}

const writeAnnotations = (title: string, destructive: boolean) =>
  toolAnnotations({ title, readOnly: false, destructive, idempotent: false, openWorld: true });

/** What a table looks like before a write, for the preview. */
async function tablePreview(client: BgaClient, tableId: number) {
  const [rec, me] = await Promise.all([getTableRecord(client, tableId), client.userId()]);
  const ranked = isRanked(rec);
  return { rec, me, ranked, view: { ...projectTable(rec, me), ranked: ranked ?? 'unknown', ranked_note: rankedNote(ranked) } };
}

// ---------------------------------------------------------------------------
// Tools

export function registerTableSetupTools(server: McpServer, client: BgaClient): void {
  server.registerTool(
    'bga_find_tables',
    {
      title: 'Find open tables',
      description: untrustedDescription(
        'Find Board Game Arena tables of one game that are open for players to join: each with its id, players, ' +
          'seats, whether it is ranked, and its page. Give the game\'s BGA name (as in its URL, e.g. cantstop) or ' +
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
      const g = await resolveGame(client, game);
      const [data, me] = await Promise.all([
        client.bgaGet<Rec>('tablemanager/tablemanager/tableinfos.html', { status: 'open', games: g.id }),
        client.userId(),
      ]);
      const byId = phpAssoc(asRec(data).tables);
      const all = Object.entries(byId).map(([id, t]) => projectTable({ id, ...asRec(t) }, me));
      const max = limit ?? 20;
      return bgaResult({
        game: g.name,
        game_id: g.id,
        ...(g.premium ? { premium: true } : {}),
        count: all.length,
        tables: all.slice(0, max),
        ...(all.length > max ? { more: all.length - max } : {}),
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
        `Set ranked true only for a game you will play yourself. ${TABLE_DERIVED} ${RANKED_WARNING} ${GATE}`,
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
      const [g, me] = await Promise.all([resolveGame(client, game), client.userId()]);
      const openIt = open ?? hotseat_players.length === 0;
      const steps: Array<{ path: string; query: Record<string, QueryValue> }> = [
        { path: 'table/table/createnew.html', query: { game: g.id, gamemode: mode, forceManual: true, is_meeting: false } },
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
          ...(g.premium ? { premium: true, premium_note: 'A premium game: creating its table may need a premium account.' } : {}),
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
            'Check bga_list_tables or the site before trying again.',
          bga_answer: created.value ?? null,
        });
      }
      const done: string[] = ['created'];
      const rest = steps.slice(1).map((s) => ({ ...s, query: { ...s.query, table: tableId } }));
      for (const s of rest) {
        const what = s.path.includes('changeoption')
          ? `set ${ranked ? 'Normal (ranked)' : 'Friendly'} mode`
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
      let after: Rec | undefined;
      try {
        after = (await tablePreview(client, Number(tableId))).view;
      } catch {
        after = undefined;
      }
      return minifiedResult({
        status: 'created',
        table_id: tableId,
        done,
        ...(after ? { table: after } : {}),
        page: `https://boardgamearena.com/table?table=${tableId}`,
        next: hotseat_players.length > 0 && !openIt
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
    path: string;
    extra: Record<string, QueryValue>;
    verb: string;
    next: string;
    warn?: (rec: Rec, me: string) => string | undefined;
  }) =>
    server.registerTool(
      o.name,
      {
        title: o.title,
        description: `${o.description} ${TABLE_DERIVED} ${RANKED_WARNING} ${GATE}`,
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
          summary: `${o.verb} ${str(p.rec.game_name) ?? 'game'} table ${table_id}`,
          account: `user ${p.me}`,
          target: String(table_id),
          revision: str(p.rec.status) ?? null,
          requests: [{ path: o.path, query }],
          preview: { table: p.view, ...(warning ? { warning } : {}) },
          args: { table_id },
          confirmToken,
        });
        if (gated) return gated;
        const r = await sendOne(client, o.path, query, o.verb.toLowerCase(), String(table_id));
        if (!r.ok) return r.result;
        return minifiedResult({
          status: 'sent',
          table_id: String(table_id),
          action: o.verb,
          ...(r.value !== null && r.value !== undefined ? { bga_answer: r.value } : {}),
          next: o.next,
        });
      },
    );

  simple({
    name: 'bga_join_table',
    title: 'Join a game table',
    description:
      'Join an open Board Game Arena table (an id from bga_find_tables or a table page). The preview shows the game, ' +
      'the players already seated and whether it is ranked. A realtime game starts when its creator starts it; ' +
      'then accept with bga_accept_game_start. A turn-based table starts by itself when full.',
    aliases: ['join a game', 'join table', 'sit at table'],
    destructive: false,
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
    path: 'table/table/quitgame.html',
    extra: { neutralized: true },
    verb: 'Leave',
    next: 'bga_list_tables shows your remaining tables.',
    warn: (rec) =>
      ['play', 'asyncplay'].includes(str(rec.status) ?? '')
        ? 'This game is IN PLAY: leaving now abandons it, which Board Game Arena penalises (and may count as a loss).'
        : undefined,
  });
}
