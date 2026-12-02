// bga_perform_action — a confirm-gated escape hatch: send any game action at
// any table, with the shared framework action shape in ./moves.ts
// (GET /<gameserver>/<game>/<game>/<action>.html?<args>&lock&table
// &noerrortracking). The game and server come from the table record; the
// action name and argument keys must be plain identifiers, and the keys the
// request adds itself (lock, table, noerrortracking) are refused. The preview
// says whether the action is listed in the current state's `possibleactions`
// (a hint, not a refusal: older games name their endpoints differently).

import { McpToolError, confirmTokenParam } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { BgaClient, QueryValue } from '../client.js';
import { phpAssoc } from '../client.js';
import { RANKED_WARNING } from '../view.js';
import { actionSpec, gameModule } from '../plugin-host/registry.js';
import { bgaMeta } from './hints.js';
import { tableIdArg } from './common.js';
import { gatedMove } from './gate.js';
import { FRAMEWORK_DERIVED, GATE, asRec, moveAnnotations, readGameTable, stateNote, str } from './moves.js';

const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const RESERVED = new Set(['lock', 'table', 'noerrortracking', 'testuser']);

const scalar = z.union([z.string().max(500), z.number(), z.boolean()]);

/** Whether the current state lists `action` among its possibleactions (undefined when it lists none). */
function listedInState(gd: Record<string, unknown>, action: string): boolean | 'unknown' {
  const id = str(asRec(gd.gamestate).id);
  const def = id !== undefined ? asRec(phpAssoc(gd.gamestates)[id]) : {};
  const pa = def.possibleactions;
  if (!Array.isArray(pa) || pa.length === 0) return 'unknown';
  return pa.includes(action);
}

export function registerPerformActionTool(server: McpServer, client: BgaClient): void {
  server.registerTool(
    'bga_perform_action',
    {
      title: 'Send a game action',
      description:
        'Send any game action at a Board Game Arena table — for a game or a move no other tool covers. Give ' +
        'the action name as the game\'s BGA client calls it (e.g. actDiceChoice) and its arguments; the game ' +
        'and server come from the table. Booleans are sent as true/false and arrays as key[]. The preview shows ' +
        'the request, whose turn it is, whether the current state lists the action, and whether the table is ' +
        'ranked. For any other game, read the action names and argument keys with bga_game_actions and the ' +
        'values from bga_get_game_state; BGA refuses a wrong move with a message and plays nothing. Prefer the ' +
        `typed tools where a game's plugin adds them (bga_get_game_state lists them as game_view.typed_tools). ${FRAMEWORK_DERIVED} ` +
        `${RANKED_WARNING} ${GATE}`,
      annotations: moveAnnotations('Send a game action'),
      _meta: bgaMeta('change', { aliases: ['bga move', 'send game action', 'play move'] }),
      inputSchema: z.object({
        table_id: tableIdArg,
        action: z
          .string()
          .regex(IDENT, 'An action name is a plain identifier (letters, digits, _).')
          .describe('The action name, as the game\'s BGA client calls it.'),
        args: z
          .record(
            z.string().regex(IDENT, 'An argument key is a plain identifier (letters, digits, _).'),
            z.union([scalar, z.array(scalar).max(50)]),
          )
          .default({})
          .describe('The action\'s arguments (lock, table, noerrortracking and, for a hot-seat seat, testuser are added by the tool).'),
        confirmToken: confirmTokenParam,
      }),
    },
    async ({ table_id, action, args, confirmToken }, ctx) => {
      const reserved = Object.keys(args).filter((k) => RESERVED.has(k));
      if (reserved.length > 0) {
        throw new McpToolError(`The tool adds ${reserved.join(', ')} itself; leave ${reserved.length === 1 ? 'it' : 'them'} out of args.`, {});
      }
      const p = await readGameTable(client, table_id);
      // At a game this MCP knows, its module says what the action takes and fills in what the table holds.
      const mod = gameModule(p.ref.game);
      const spec = actionSpec(p.ref.game, action);
      const given = args as Record<string, QueryValue>;
      const gameArgs = mod?.fillArgs ? mod.fillArgs(p.gd, action, given) : given;
      if (spec) {
        const missing = Object.entries(spec.args)
          .filter(([k, meaning]) => gameArgs[k] === undefined && !/^optional/i.test(meaning))
          .map(([k, meaning]) => `${k} (${meaning})`);
        if (missing.length > 0) {
          throw new McpToolError(`${mod!.label}'s ${action} needs ${missing.join(', ')}.`, {
            hint: `Or use ${spec.tool}, which works the arguments out for you.`,
          });
        }
      }
      return gatedMove(client, ctx, {
        tool: 'bga_perform_action',
        gameLabel: p.ref.game,
        action,
        summary: `Send ${action} at ${p.ref.game} table ${p.ref.tableId}`,
        plan: p,
        gameArgs,
        preview: {
          game_action: action,
          args: gameArgs,
          listed_in_possibleactions: listedInState(p.gd, action),
          ...(spec ? { known_action: { args: spec.args, verified: spec.verified, typed_tool: spec.tool } } : {}),
          ...stateNote(p),
        },
        args: { table_id, action, args },
        confirmToken,
        next: 'Read the new position with bga_get_game_state.',
      });
    },
  );
}
