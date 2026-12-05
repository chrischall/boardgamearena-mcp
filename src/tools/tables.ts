import { briefLine, briefResult, mapWithConcurrency, resolveView, viewParam } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { BgaClient } from '../client.js';
import {
  gameRefOf,
  getGamedatas,
  getHistoryMoves,
  getTableRecord,
  listMyTables,
  projectMove,
  projectTable,
  summarizeState,
  turnOf,
} from '../tables.js';
import { BGA_WHO_WROTE, RANKED_WARNING, bgaResult, untrustedDescription } from '../view.js';
import { bgaMeta, LOOKUP } from './hints.js';
import { readAnnotations, tableIdArg } from './common.js';
import { activeHotseat, classifyTurn, type SeatTurn } from './moves.js';
import { gameModule, typedTools } from '../plugin-host/registry.js';

import type { Rec } from '../records.js';

/** Whose turn is read from gamedatas for at most this many tables per call. */
export const MAX_TURN_CHECKS = 10;

const TURN_CONCURRENCY = 3;

/** A plugin's position reader, kept from failing the whole read when it throws on an unexpected table. */
function positionOf(read: (gd: Record<string, unknown>, actor: string | undefined) => unknown, gd: Record<string, unknown>, actor: string | undefined) {
  try {
    return { position: read(gd, actor) };
  } catch (e) {
    return { position_error: `The game plugin could not read the position: ${e instanceof Error ? e.message : String(e)}` };
  }
}

type TableTurn = SeatTurn | { turn: 'not checked' } | { turn: 'not started' };

/**
 * Whose turn it is at each table (the first {@link MAX_TURN_CHECKS}); a failed read is `unknown`. A hot-seat
 * seat's turn, and a state where you or one of them is still to act, count as yours (as bga_wait_for_turn does).
 */
async function turnsFor(client: BgaClient, tables: Rec[], me: string): Promise<TableTurn[]> {
  const checked = await mapWithConcurrency(tables.slice(0, MAX_TURN_CHECKS), TURN_CONCURRENCY, async (t) => {
    try {
      return classifyTurn(t, await getGamedatas(client, gameRefOf(t, String(t.id))), me);
    } catch {
      return { turn: 'unknown' } as SeatTurn;
    }
  });
  return [...checked, ...tables.slice(MAX_TURN_CHECKS).map(() => ({ turn: 'not checked' as const }))];
}

/** Whose turn at each table; a table from the open-table read has not started, so no game state is read for it. */
async function turnsWithOpen(client: BgaClient, tables: Rec[], openIds: Set<string>, me: string): Promise<TableTurn[]> {
  const inPlay = tables.filter((t) => !openIds.has(String(t.id)));
  const turns = await turnsFor(client, inPlay, me);
  let i = 0;
  return tables.map((t) => (openIds.has(String(t.id)) ? { turn: 'not started' as const } : turns[i++]!));
}

function briefStatus(t: TableTurn): string {
  switch (t.turn) {
    case 'yours':
      return 'seat' in t && t.seat === 'hotseat' ? 'your turn (hot seat)' : 'your turn';
    case 'waiting': {
      const who = 'active_player_name' in t && t.active_player_name ? t.active_player_name.slice(0, 30) : undefined;
      return who ? `waiting on ${who}` : 'waiting on others';
    }
    case 'everyone':
      return 'everyone to act';
    case 'not checked':
      return 'turn not checked';
    case 'not started':
      return 'not started';
    default:
      return 'turn unknown';
  }
}

const LIST_VIEWS = ['compact', 'full', 'brief'] as const;

export function registerTableTools(server: McpServer, client: BgaClient): void {
  server.registerTool(
    'bga_list_tables',
    {
      title: 'List my Board Game Arena tables',
      description: untrustedDescription(
        'List the Board Game Arena tables you are playing at (status "play") — game, table id, ranked or not, ' +
          'players in seat order, progression — and whose turn it is at each (read from each game\'s state for up ' +
          `to ${MAX_TURN_CHECKS} tables): "yours" (with \`seat\`: "you", or "hotseat" for a hot-seat seat you ` +
          'play), "waiting" (with who), "everyone" (all act at once, and BGA did not say who still has to) or ' +
          '"unknown". Where several players act at once it is "yours" while you or one of your hot-seat seats ' +
          'still has to act. Tables waiting on you are counted in `your_turn`. Use a table id with ' +
          'bga_get_game_state. ' +
          'include_open true also lists your tables not yet started (open for players, turn "not started"): use it to ' +
          'check whether a table you just created or joined exists. Read-only.',
      ),
      annotations: readAnnotations('List my Board Game Arena tables'),
      _meta: bgaMeta('whats-new', {
        canonical: true,
        aliases: ['board game arena', 'bga', 'my board games', 'whose turn', 'games waiting on me', 'my turn'],
      }),
      inputSchema: z.object({
        view: z
          .enum(LIST_VIEWS)
          .optional()
          .describe(
            'compact (default): each table\'s id, game, ranked flag, players, progression, url and whose turn; ' +
              '"full": the table records as BGA sends them (options included) plus whose turn; "brief": one line ' +
              'per table, "<game> table <id> (ranked|unranked) — no date — <your turn|waiting on …|…>", your ' +
              'turn first, plus "-- none" when there are no tables.',
          ),
        include_open: z
          .boolean()
          .optional()
          .describe('Also list your tables that have not started yet (open for players to join). Default false: tables in play only.'),
      }),
    },
    async ({ view, include_open }) => {
      const { me, tables, openIds, openError } = await listMyTables(client, { includeOpen: include_open === true });
      const turns = await turnsWithOpen(client, tables, openIds, me);
      const rows = tables.map((t, i) => ({ t, turn: turns[i]! }));
      if (view === 'brief') {
        const ordered = [...rows.filter((r) => r.turn.turn === 'yours'), ...rows.filter((r) => r.turn.turn !== 'yours')];
        const lines = ordered.map(({ t, turn }) => {
          const p = projectTable(t, me);
          const tag = p.ranked === true ? ' (ranked)' : p.ranked === false ? ' (unranked)' : '';
          return briefLine({ title: `${String(p.game ?? 'game')} table ${String(p.id)}${tag}`, status: briefStatus(turn) });
        });
        return briefResult(lines, {
          whoWrote: BGA_WHO_WROTE,
          ...(openError !== undefined ? { errors: ['your open tables could not be read: only tables in play are listed'] } : {}),
        });
      }
      const full = view === 'full';
      const out = rows.map(({ t, turn }) => ({ ...(full ? t : projectTable(t, me)), ...turn }));
      return bgaResult({
        tables: out,
        count: out.length,
        your_turn: rows.filter((r) => r.turn.turn === 'yours').length,
        ...(openError !== undefined ? { open_note: `Your open tables could not be read (${openError}): only tables in play are listed.` } : {}),
        ...(rows.some((r) => r.turn.turn === 'not checked')
          ? { turn_note: `Whose turn was read for the first ${MAX_TURN_CHECKS} tables only ("not checked" on the rest).` }
          : {}),
      });
    },
  );

  server.registerTool(
    'bga_get_table',
    {
      title: 'Read a Board Game Arena table',
      description: untrustedDescription(
        'Read one Board Game Arena table: game, status (setup / play / archive …), ranked or not, game server, ' +
          'players in seat order, progression, the game page url, and why it ended when archived. Read-only.',
      ),
      annotations: readAnnotations('Read a Board Game Arena table'),
      _meta: LOOKUP,
      inputSchema: z.object({
        table_id: tableIdArg,
        view: viewParam(['compact', 'full'], { note: '"full" returns the table record as sent (options included).' }),
      }),
    },
    async ({ table_id, view }) => {
      const [rec, me] = await Promise.all([getTableRecord(client, table_id), client.userId().catch(() => undefined)]);
      return bgaResult(resolveView(view, ['compact', 'full']) === 'full' ? rec : projectTable(rec, me));
    },
  );

  server.registerTool(
    'bga_get_game_state',
    {
      title: 'Read a Board Game Arena game state',
      description: untrustedDescription(
        'Read the live state of the game at a Board Game Arena table: the current state by name (e.g. Can\'t ' +
          'Stop\'s diceChoice / continueChoice), its possible actions and args (the choices on offer), whose turn ' +
          'it is and whether it is yours, players with scores, and the game\'s own fields (board, columns, cards …) ' +
          `as BGA sends them. ${RANKED_WARNING} Read-only.`,
      ),
      annotations: readAnnotations('Read a Board Game Arena game state'),
      _meta: LOOKUP,
      inputSchema: z.object({
        table_id: tableIdArg,
        view: z
          .enum(['brief', 'full'])
          .optional()
          .describe(
            'brief (default): the state (id, name, type, possible actions, args, active player), your_turn, ' +
              'players, move number and the game\'s own fields under game_data (over 20,000 chars: game_data_outline ' +
              'instead; read a part with bga_game_data {path}); "full": the whole gamedatas as ' +
              'BGA sends it (state definitions included) plus state_name and the table summary.',
          ),
      }),
    },
    async ({ table_id, view }) => {
      const rec = await getTableRecord(client, table_id);
      const ref = gameRefOf(rec, table_id);
      const [first, me] = await Promise.all([getGamedatas(client, ref), client.userId().catch(() => undefined)]);
      // When one of the user's hot-seat seats is to act, read the table as that seat: its private args are only there.
      const seat = me !== undefined ? activeHotseat(rec, first, me) : undefined;
      const gd = seat !== undefined ? await getGamedatas(client, ref, seat) : first;
      if (view === 'full') {
        return bgaResult({
          ...gd,
          state_name: turnOf(gd, me).state_name,
          table: projectTable(rec, me),
          ...(seat !== undefined ? { viewing_as: { player_id: seat, hotseat: true } } : {}),
        });
      }
      // At a game this MCP knows, add the decoded position (as the seat read), its notes and its typed tools.
      const mod = gameModule(ref.game);
      const gameView = mod
        ? {
            game_view: {
              ...(mod.position ? positionOf(mod.position, gd, seat ?? me) : {}),
              notes: mod.notes,
              typed_tools: typedTools(mod),
            },
          }
        : {};
      return bgaResult({ ...summarizeState(gd, rec, me, seat), ...gameView });
    },
  );

  server.registerTool(
    'bga_get_history',
    {
      title: 'Read a Board Game Arena game log',
      description: untrustedDescription(
        'Read the move history (game log) of a Board Game Arena table: per move its id, time (UTC) and each ' +
          'event — its type, the log line as text (e.g. "PlayerOne rolls 2, 2, 4, 5") and, for state changes, the ' +
          'state. The newest `last` moves are returned. Read-only.',
      ),
      annotations: readAnnotations('Read a Board Game Arena game log'),
      _meta: LOOKUP,
      inputSchema: z.object({
        table_id: tableIdArg,
        from: z.coerce
          .number()
          .int()
          .min(0)
          .optional()
          .describe('Only notifications from this packet id on (default 0 = the whole game).'),
        last: z.coerce
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe('Return only the newest N moves (default 50).'),
        view: viewParam(['compact', 'full'], {
          note: '"full" returns each move as BGA sends it, event args included.',
        }),
      }),
    },
    async ({ table_id, from, last, view }) => {
      const rec = await getTableRecord(client, table_id);
      const ref = gameRefOf(rec, table_id);
      const moves = await getHistoryMoves(client, ref, from ?? 0);
      const kept = moves.slice(-(last ?? 50));
      const full = resolveView(view, ['compact', 'full']) === 'full';
      return bgaResult({
        table_id: ref.tableId,
        game: ref.game,
        moves: full ? kept : kept.map(projectMove),
        count: kept.length,
        total: moves.length,
      });
    },
  );
}
