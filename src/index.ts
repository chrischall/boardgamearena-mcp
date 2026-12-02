#!/usr/bin/env node
// boardgamearena-mcp entrypoint.
//
// Two ways to reach Board Game Arena (src/transport-select.ts):
// - direct (the default): with BGA_USERNAME and BGA_PASSWORD set, this process
//   signs in to BGA itself on the first call and keeps the session cookies;
// - bridge (the fallback, without them): every request rides the user's
//   signed-in boardgamearena.com tab, relayed through the ContextMint Bridge
//   browser extension over the shared fetchproxy concentrator port (default
//   37149, override BGA_WS_PORT).
//
// Boot: build the transport + client once (outside runMcp — its factory runs
// per served connection), start() it BEFORE stdio connects (the bridge loads
// its identity), then serve. There is no required config: a failed sign-in or a
// signed-out browser surfaces on the first call, not at boot.
import { readPortEnv, runMcp } from '@chrischall/mcp-utils';
import { BgaClient } from './client.js';
import { DEFAULT_PORT, FetchproxyTransport } from './transport-fetchproxy.js';
import { DirectTransport } from './transport-direct.js';
import { readCredentials } from './transport-select.js';
import { loadLocalEnv } from './local-env.js';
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
import { loadPlugins } from './plugin-host/loader.js';
import { activatePlugins } from './plugin-host/registry.js';
import { registerPluginTools } from './plugin-host/tools.js';
import { VERSION } from './version.js';

// Running from a clone, a git-ignored .env in the repo root can hold BGA_USERNAME /
// BGA_PASSWORD (real env vars win). Read it before any BGA_* setting is.
await loadLocalEnv(import.meta.url);

// Game plugins: the built-ins plus any .js/.mjs in BGA_PLUGINS_DIR (default
// ~/.boardgamearena-mcp/plugins). A bad plugin is skipped with a stderr warning.
activatePlugins(await loadPlugins());

const credentials = readCredentials();
const port = readPortEnv('BGA_WS_PORT', DEFAULT_PORT);
const transport = credentials
  ? new DirectTransport({ credentials, version: VERSION })
  : new FetchproxyTransport({ port, version: VERSION });
const how = credentials
  ? 'signs in to Board Game Arena directly with BGA_USERNAME / BGA_PASSWORD (no browser needed).'
  : `fetchproxy bridge on 127.0.0.1:${port}. Install ContextMint Bridge ` +
    '(https://github.com/nullnet-app/contextmint-bridge) and sign in to https://boardgamearena.com in that ' +
    'browser, or set BGA_USERNAME / BGA_PASSWORD to sign in directly.';
const client = new BgaClient({ transport });
await client.start();

await runMcp({
  name: 'boardgamearena-mcp',
  version: VERSION,
  deps: client,
  tools: [
    (server) => registerHealthcheckTools(server, client),
    (server) => registerTableTools(server, client),
    (server) => registerPluginTools(server, client),
    (server) => registerGameActionsTool(server, client),
    (server) => registerGameRulesTool(server, client),
    (server) => registerPlayTool(server, client),
    (server) => registerGameDataTool(server, client),
    (server) => registerPerformActionTool(server, client),
    (server) => registerAutoplayTools(server, client),
    (server) => registerTableSetupTools(server, client),
    (server) => registerAccountTool(server, client),
  ],
  banner:
    `[boardgamearena-mcp] v${VERSION} — ${how} Outside assistance in RANKED Board Game Arena games breaks BGA rules: use it at friendly / ` +
    'unranked tables. This project was developed and is maintained by AI (Claude). Use at your own discretion.',
  shutdown: { onSignal: () => client.close() },
});
