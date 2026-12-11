// The core (non-plugin) tool registrars, in listing order, and the tool names they
// register. index.ts and tests/helpers.ts register these, then the plugin tools
// last; the loader reserves these names so a dropped-in plugin cannot take one
// (a clash would otherwise make registerTool throw and stop the server).

import type { McpServer } from '@modelcontextprotocol/server';
import type { BgaClient } from './client.js';
import { registerHealthcheckTools } from './tools/healthcheck.js';
import { registerTableTools } from './tools/tables.js';
import { registerGameActionsTool } from './tools/game-actions.js';
import { registerGameRulesTool } from './tools/game-rules.js';
import { registerPlayTool } from './tools/play.js';
import { registerGameDataTool } from './tools/game-data.js';
import { registerPerformActionTool } from './tools/perform-action.js';
import { registerAutoplayTools } from './tools/autoplay.js';
import { registerTableSetupTools } from './tools/table-setup.js';
import { registerAccountTool } from './tools/account.js';
import { registerChatTools } from './tools/chat.js';

export type Registrar = (server: McpServer, client: BgaClient) => void;

export const CORE_REGISTRARS: readonly Registrar[] = [
  registerHealthcheckTools,
  registerTableTools,
  registerGameActionsTool,
  registerGameRulesTool,
  registerPlayTool,
  registerGameDataTool,
  registerPerformActionTool,
  registerAutoplayTools,
  registerTableSetupTools,
  registerAccountTool,
  registerChatTools,
];

/** Any property is a no-op function: registration never calls BGA, it only wires handlers. */
const inert = <T extends object>(over: Partial<Record<string | symbol, unknown>> = {}): T =>
  new Proxy(over, { get: (o, k) => (k in o ? o[k] : () => undefined) }) as T;

let cached: ReadonlySet<string> | undefined;

/** The names the core registrars register, read by running them against a recording server. */
export function coreToolNames(): ReadonlySet<string> {
  if (cached) return cached;
  const names = new Set<string>();
  const server = inert<McpServer>({ registerTool: (name: string) => void names.add(name) });
  for (const r of CORE_REGISTRARS) r(server, inert<BgaClient>());
  return (cached = names);
}
