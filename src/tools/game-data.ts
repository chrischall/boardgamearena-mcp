// bga_game_data — any game's own data (gamedatas), read as the seat to act: an outline
// to find where the game keeps things (a board, a circuit's corners, a car's engine),
// then any path in full. With bga_game_rules (what matters), bga_search_game_code (what
// a field means) and bga_get_game_state (what is on offer), a model can learn a game it
// has no advisor for. Read-only.

import { McpToolError } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { BgaClient } from '../client.js';
import { keysNear, outline, pickPath } from '../game-data.js';
import { RANKED_WARNING, bgaResult, untrustedDescription } from '../view.js';
import { bgaMeta } from './hints.js';
import { readAnnotations, tableIdArg } from './common.js';
import { readGameTable } from './moves.js';

export function registerGameDataTool(server: McpServer, client: BgaClient): void {
  server.registerTool(
    'bga_game_data',
    {
      title: 'A game\'s own data',
      description: untrustedDescription(
        'Read the data the game at a Board Game Arena table keeps (its gamedatas: board, map or circuit, ' +
          'pieces, each player\'s private cards and resources), as the seat to act at a hot-seat table. Without ' +
          '`path` it returns an outline: field names, sizes and the shape of one entry of each list or map, to find ' +
          'where things are (e.g. circuitDatas.corners in Heat holds each corner\'s speed limit). With `path` ' +
          '(dotted, e.g. "circuitDatas.corners" or "constructors.0.engine") it returns that value in full. Use it ' +
          'with bga_game_rules (what matters in the game) and bga_search_game_code (how the game uses a field). ' +
          `Read-only. ${RANKED_WARNING}`,
      ),
      annotations: readAnnotations('A game\'s own data'),
      _meta: bgaMeta('lookup', { aliases: ['game data', 'board data', 'gamedatas', 'where is the board'] }),
      inputSchema: z.object({
        table_id: tableIdArg,
        path: z.string().max(200).regex(/^[A-Za-z0-9_.\- ]*$/).optional().describe('Dotted path into the data; omit for the outline.'),
        depth: z.coerce.number().int().min(1).max(6).optional().describe('Outline depth (default 3).'),
        max_chars: z.coerce.number().int().min(200).max(100000).optional().describe('Largest value returned whole (default 20000); bigger ones come back outlined.'),
      }),
    },
    async ({ table_id, path, depth, max_chars }) => {
      const p = await readGameTable(client, table_id);
      const base = {
        table_id: p.ref.tableId,
        game: p.ref.game,
        ...(p.actor !== p.me ? { viewing_as: { player_id: p.actor, hotseat: true } } : {}),
      };
      if (!path) return bgaResult({ ...base, outline: outline(p.gd, depth ?? 3) });
      const value = pickPath(p.gd, path);
      if (value === undefined) {
        const near = keysNear(p.gd, path);
        throw new McpToolError(`${p.ref.game} has no "${path}" in its data.`, {
          hint: `At ${near.at} the keys are: ${near.keys.join(', ')}. Call without path for the outline.`,
        });
      }
      const limit = max_chars ?? 20000;
      const json = JSON.stringify(value);
      if (json.length > limit) {
        return bgaResult({ ...base, path, truncated: true, size_chars: json.length, outline: outline(value, depth ?? 3), caveat: 'Too big to return whole: here is its outline. Ask for a deeper path, or raise max_chars.' });
      }
      return bgaResult({ ...base, path, value });
    },
  );
}
