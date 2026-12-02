// Playing the advisor's move, for any game with an advisor in its module
// (src/games/modules.ts): one path for the generic bga_play_recommended and the
// typed bga_<game>_play_recommended tools. Read the table (as the hot-seat seat
// to act, when it is one), refuse ranked tables and someone else's turn, ask the
// game's advisor, fill in what the table holds, send through the shared gate.

import { McpToolError, confirmTokenParam } from '@chrischall/mcp-utils';
import type { McpServer, ServerContext } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { BgaClient } from '../client.js';
import { GAME_MODULES, gameModule } from '../games/modules.js';
import { isRanked } from '../tables.js';
import { RANKED_WARNING } from '../view.js';
import { bgaMeta } from './hints.js';
import { tableIdArg } from './common.js';
import { GATE, gatedMove, moveAnnotations, readGameTable, refuseIfNotMyTurn, stateNote } from './moves.js';

/** The games with an advisor, by BGA name. */
export const advisedGames = (): string[] => Object.values(GAME_MODULES).filter((m) => m.recommend).map((m) => m.game);

export async function playRecommended(
  client: BgaClient,
  ctx: ServerContext,
  o: { tool: string; tableId: number; confirmToken: string | undefined; game?: string },
) {
  const fixed = o.game ? gameModule(o.game) : undefined;
  const p = await readGameTable(client, o.tableId, fixed ? { name: fixed.game, label: fixed.label } : undefined);
  const mod = gameModule(p.ref.game);
  if (!mod?.recommend) {
    throw new McpToolError(`There is no advisor for ${p.ref.game}: this MCP advises ${advisedGames().join(', ')}.`, {
      hint: 'Play it yourself: bga_game_rules (the rules), bga_get_game_state (what is on offer), bga_game_actions (how to send it), bga_perform_action.',
    });
  }
  const ranked = isRanked(p.rec);
  if (ranked !== false) {
    throw new McpToolError(
      `Table ${o.tableId} is ${ranked ? 'RANKED' : 'not known to be unranked'}: autoplay is refused there, because a ` +
        'program playing for you in ranked games breaks Board Game Arena\'s rules.',
      { hint: 'Use a friendly / unranked table, or decide the move yourself.' },
    );
  }
  refuseIfNotMyTurn(p, 'bga_wait_for_turn waits until it is.');
  const r = mod.recommend({ gd: p.gd, actor: p.actor, tableId: p.ref.tableId });
  const gameArgs = mod.fillArgs ? mod.fillArgs(p.gd, r.action, r.args) : r.args;
  return gatedMove(client, ctx, {
    tool: o.tool,
    gameLabel: mod.label,
    action: r.action,
    summary: `${r.label} at ${mod.label} table ${p.ref.tableId} (the advisor's recommendation)`,
    plan: p,
    gameArgs,
    preview: { move: r.label, why: r.why, game_action: r.action, ...gameArgs, ...(r.preview ?? {}), ...stateNote(p) },
    args: { table_id: o.tableId },
    confirmToken: o.confirmToken,
    next: `bga_wait_for_turn, then ${o.tool} again, until the game ends.`,
  });
}

export function registerPlayTool(server: McpServer, client: BgaClient): void {
  server.registerTool(
    'bga_play_recommended',
    {
      title: 'Play the recommended move',
      description:
        'Play the advisor\'s move for whatever decision is pending at a Board Game Arena table, for any game this ' +
        `MCP has an advisor for (${advisedGames().join(', ')}): the game is read from the table. Plays your seat ` +
        'or, at a hot-seat table, the hot-seat seat to act (from its own point of view). Loop bga_wait_for_turn and ' +
        'this to play a whole game. Other games are refused with the route to play them yourself (bga_game_rules, ' +
        'bga_game_actions, bga_perform_action). REFUSED on ranked tables (and when the ranked flag is unknown): ' +
        `autoplay is only for friendly / unranked tables. ${RANKED_WARNING} ${GATE}`,
      annotations: moveAnnotations('Play the recommended move'),
      _meta: bgaMeta('change', { aliases: ['autoplay', 'play for me', 'play my turn', 'make the best move'] }),
      inputSchema: z.object({ table_id: tableIdArg, confirmToken: confirmTokenParam }),
    },
    async ({ table_id, confirmToken }, ctx) =>
      playRecommended(client, ctx, { tool: 'bga_play_recommended', tableId: table_id, confirmToken }),
  );
}
