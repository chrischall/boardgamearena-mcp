// bga_game_actions — how any game sends its actions, read from the game's own
// client code (../game-code.ts). With bga_get_game_state (what is on offer)
// and bga_perform_action (send one), it lets the model play a game no typed
// tool covers. Read-only: it reads the table, the game page (for the code
// version, remembered per table for 5 minutes) and the public code; it sends nothing.

import { McpToolError } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { phpAssoc, type BgaClient } from '../client.js';
import { searchCode } from '../game-data.js';
import { codeFilesOf, codeVersionOf, findActionCalls, findDynamicCalls, type ActionCall } from '../game-code.js';
import { gameRefOf, getGamedatas, getTableRecord, stateName } from '../tables.js';
import { RANKED_WARNING, bgaResult, untrustedDescription } from '../view.js';
import { actionSpec, gameModule } from '../plugin-host/registry.js';
import { bgaMeta } from './hints.js';
import { readAnnotations, tableIdArg } from './common.js';
import { asRec, str } from './moves.js';

const HOW_TO_SEND =
  'Send an action with bga_perform_action {table_id, action, args}: args are the keys listed here, with values ' +
  'taken from the state\'s args (bga_get_game_state) as the snippet shows — an id or a number, whichever the code ' +
  'reads. A key marked json is sent as a JSON string (e.g. "[12,14]"). The tool adds lock, table and, for a ' +
  'hot-seat seat, testuser. BGA refuses a wrong move with an error message and plays nothing: read it, fix, retry.';

/** How long a table's game-page read (code version and files) is reused: a release can change them. */
const GAME_PAGE_TTL_MS = 5 * 60_000;

interface Code {
  version: string;
  files: string[];
  text: string;
}

export function registerGameActionsTool(server: McpServer, client: BgaClient): void {
  /** Code already read, by game/version (a few games at most in one session). */
  const cache = new Map<string, Code>();

  /** The game page's code version and file list, by table, for GAME_PAGE_TTL_MS: the page is large. */
  const pages = new Map<string, { version: string; files: string[]; at: number }>();

  const readPage = async (game: string, gameserver: string, tableId: string) => {
    const key = `${gameserver}/${game}/${tableId}`;
    const hit = pages.get(key);
    if (hit && Date.now() - hit.at < GAME_PAGE_TTL_MS) return hit;
    pages.delete(key);
    const html = await client.pageGet(`/${gameserver}/${game}`, { table: tableId });
    const version = codeVersionOf(html, game);
    if (!version) {
      throw new McpToolError(`The ${game} game page names no client-code version, so its actions cannot be read.`, {
        hint: 'Open the table in the browser once, then retry; or read the actions from bga_get_game_state.',
      });
    }
    const page = { version, files: codeFilesOf(html, game), at: Date.now() };
    if (pages.size >= 32) pages.delete(pages.keys().next().value!);
    pages.set(key, page);
    return page;
  };

  const readCode = async (game: string, gameserver: string, tableId: string): Promise<Code> => {
    const { version, files: listed } = await readPage(game, gameserver, tableId);
    const key = `${game}/${version}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const files: string[] = [];
    const texts: string[] = [];
    for (const f of listed) {
      const t = await client.codeGet(game, version, f);
      if (t !== undefined) {
        files.push(f);
        texts.push(t);
      }
    }
    if (files.length === 0) {
      throw new McpToolError(`No client code was found for ${game} (version ${version}).`, {
        hint: 'The game may load its code another way; read the actions from bga_get_game_state.',
      });
    }
    const code = { version, files, text: texts.join('\n') };
    if (cache.size >= 8) cache.delete(cache.keys().next().value!);
    cache.set(key, code);
    return code;
  };

  server.registerTool(
    'bga_game_actions',
    {
      title: 'How a game sends its actions',
      description: untrustedDescription(
        'Read how the game at a Board Game Arena table sends its actions, from the game\'s own client code: for ' +
          'each action the current state offers (or `action`, or every state with `all_states`), the argument ' +
          'names it sends, which are JSON strings, and a snippet of the code around the call showing where each ' +
          'value comes from. Use it with bga_get_game_state (what is on offer now) and bga_perform_action (send ' +
          'one) to play any game. Works for games without their own tools. Read-only: sends no move. ' +
          RANKED_WARNING,
      ),
      annotations: readAnnotations('How a game sends its actions'),
      _meta: bgaMeta('lookup', { aliases: ['game actions', 'how do i play this game', 'action arguments'] }),
      inputSchema: z.object({
        table_id: tableIdArg,
        action: z
          .string()
          .regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/)
          .optional()
          .describe('One action to look up (from any state), with every call site.'),
        all_states: z.boolean().optional().describe('Every action of every state, one call site each.'),
        context: z.coerce
          .number()
          .int()
          .min(50)
          .max(1500)
          .optional()
          .describe('Characters of code either side of each call (default 250; 150 with all_states).'),
      }),
    },
    async ({ table_id, action, all_states, context }) => {
      const rec = await getTableRecord(client, table_id);
      const ref = gameRefOf(rec, table_id);
      const gd = await getGamedatas(client, ref);
      const states = Object.values(phpAssoc(gd.gamestates)).map(asRec);
      const statesOf = (a: string) =>
        [...new Set(states.filter((s) => Array.isArray(s.possibleactions) && s.possibleactions.includes(a)).map((s) => str(s.name) ?? '?'))];
      const current = asRec(phpAssoc(gd.gamestates)[str(asRec(gd.gamestate).id) ?? '']);
      const currentActions = Array.isArray(current.possibleactions) ? current.possibleactions.map(String) : [];
      const names = action
        ? [action]
        : all_states
          ? [...new Set(states.flatMap((s) => (Array.isArray(s.possibleactions) ? s.possibleactions.map(String) : [])))]
          : currentActions;

      const code = await readCode(ref.game, ref.gameserver, ref.tableId);
      const ctx = context ?? (all_states ? 150 : 250);
      const actions = names.map((name) => {
        const calls: ActionCall[] = findActionCalls(code.text, name, ctx);
        const spec = actionSpec(ref.game, name);
        return {
          name,
          // What a live game showed this action takes: trust it over the code's suggestion.
          ...(spec ? { known: { args: spec.args, verified: spec.verified, typed_tool: spec.tool } } : {}),
          states: statesOf(name),
          ...(action ? { in_current_state: currentActions.includes(name) } : {}),
          found: calls.length > 0,
          calls: all_states ? calls.slice(0, 1) : calls,
        };
      });
      // An action never called with its own argument object may be sent under a variable name.
      const unclear = actions.some((a) => !('known' in a) && !a.calls.some((c) => c.args.length > 0));
      const mod = gameModule(ref.game);
      const dynamic = unclear ? findDynamicCalls(code.text, ctx, 5) : [];
      return bgaResult({
        table_id: ref.tableId,
        game: ref.game,
        code_version: code.version,
        code_files: code.files,
        state: { name: stateName(gd) ?? 'unknown', possibleactions: currentActions },
        actions,
        ...(dynamic.length > 0 ? { dynamic_calls: dynamic } : {}),
        ...(mod ? { game_notes: mod.notes } : {}),
        how_to_send: HOW_TO_SEND,
      });
    },
  );

  server.registerTool(
    'bga_search_game_code',
    {
      title: 'Search a game\'s code',
      description: untrustedDescription(
        'Search the game at a Board Game Arena table\'s own client code for a word (case-insensitive), to learn ' +
          'what a data field or state argument means from how the game uses it — e.g. "corners" or ' +
          '"distanceToCorner" in Heat, "speed_cards" in Downforce. Returns the number of hits and code around the ' +
          'first few. Pairs with bga_game_data (where the data is) and bga_game_rules (what the rules say). ' +
          `Read-only. ${RANKED_WARNING}`,
      ),
      annotations: readAnnotations('Search a game\'s code'),
      _meta: bgaMeta('lookup', { aliases: ['search game code', 'what does this field mean'] }),
      inputSchema: z.object({
        table_id: tableIdArg,
        query: z.string().min(2).max(80).describe('The text to find (a field name, a word in the UI).'),
        context: z.coerce.number().int().min(30).max(1500).optional().describe('Characters either side of each hit (default 200).'),
        max_hits: z.coerce.number().int().min(1).max(30).optional().describe('Snippets returned (default 8).'),
      }),
    },
    async ({ table_id, query, context, max_hits }) => {
      const ref = gameRefOf(await getTableRecord(client, table_id), table_id);
      const code = await readCode(ref.game, ref.gameserver, ref.tableId);
      const r = searchCode(code.text, query, context ?? 200, max_hits ?? 8);
      return bgaResult({ table_id: ref.tableId, game: ref.game, code_version: code.version, query, ...r });
    },
  );
}
