#!/usr/bin/env node
// boardgamearena-mcp entrypoint.
//
// Board Game Arena's session (cookies + the per-page request token) lives in
// the browser, so every request rides the user's signed-in boardgamearena.com
// tab, relayed through the ContextMint Bridge browser extension over the shared
// fetchproxy concentrator port (default 37149, override BGA_WS_PORT).
//
// Boot: build the transport + client once (outside runMcp — its factory runs
// per served connection), load the bridge identity with start() BEFORE stdio
// connects, then serve. There is no required config: a signed-out browser
// surfaces on the first call, not at boot.
import { readPortEnv, runMcp } from '@chrischall/mcp-utils';
import { BgaClient } from './client.js';
import { DEFAULT_PORT, FetchproxyTransport } from './transport-fetchproxy.js';
import { registerHealthcheckTools } from './tools/healthcheck.js';
import { registerTableTools } from './tools/tables.js';
import { registerCantStopTools } from './tools/cantstop.js';
import { registerPickominoTools } from './tools/pickomino.js';
import { registerDownforceTools } from './tools/downforce.js';
import { registerSechsnimmtTools } from './tools/sechsnimmt.js';
import { registerGameActionsTool } from './tools/game-actions.js';
import { registerGameRulesTool } from './tools/game-rules.js';
import { registerPlayTool } from './tools/play.js';
import { registerGameDataTool } from './tools/game-data.js';
import { registerPerformActionTool } from './tools/perform-action.js';
import { registerAutoplayTools } from './tools/autoplay.js';
import { VERSION } from './version.js';

const port = readPortEnv('BGA_WS_PORT', DEFAULT_PORT);
const transport = new FetchproxyTransport({ port, version: VERSION });
const client = new BgaClient({ transport });
await client.start();

await runMcp({
  name: 'boardgamearena-mcp',
  version: VERSION,
  deps: client,
  tools: [
    (server) => registerHealthcheckTools(server, client),
    (server) => registerTableTools(server, client),
    (server) => registerCantStopTools(server, client),
    (server) => registerPickominoTools(server, client),
    (server) => registerDownforceTools(server, client),
    (server) => registerSechsnimmtTools(server, client),
    (server) => registerGameActionsTool(server, client),
    (server) => registerGameRulesTool(server, client),
    (server) => registerPlayTool(server, client),
    (server) => registerGameDataTool(server, client),
    (server) => registerPerformActionTool(server, client),
    (server) => registerAutoplayTools(server, client),
  ],
  banner:
    `[boardgamearena-mcp] v${VERSION} — fetchproxy bridge on 127.0.0.1:${port}. Install ContextMint Bridge ` +
    '(https://github.com/nullnet-app/contextmint-bridge) and sign in to https://boardgamearena.com in that ' +
    'browser. Outside assistance in RANKED Board Game Arena games breaks BGA rules: use it at friendly / ' +
    'unranked tables. This project was developed and is maintained by AI (Claude). Use at your own discretion.',
  shutdown: { onSignal: () => client.close() },
});
