import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { BgaClient } from '../client.js';
import { getAccount } from '../account.js';
import { bgaResult } from '../view.js';
import { bgaMeta } from './hints.js';
import { readAnnotations } from './common.js';

export function registerAccountTool(server: McpServer, client: BgaClient): void {
  server.registerTool(
    'bga_whoami',
    {
      title: 'Your Board Game Arena account',
      description:
        'Who this server is signed in to Board Game Arena as: the user id and name, whether the account is premium ' +
        '(premium games need it, unless a game is listed in premium_game_access), whether BGA counts it as a ' +
        'beginner, its karma (the reputation % a table\'s reputation filter compares) and games played. Never ' +
        'returns email or other personal details. Read-only.',
      annotations: readAnnotations('Your Board Game Arena account'),
      _meta: bgaMeta('lookup', { aliases: ['who am i', 'my account', 'am i premium', 'my bga profile'] }),
      inputSchema: z.object({}),
    },
    async () => bgaResult({ ...(await getAccount(client)), signed_in_via: client.mode }),
  );
}
