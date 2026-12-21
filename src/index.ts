#!/usr/bin/env node
// boardgamearena-mcp entrypoint.
//
// Two ways to reach Board Game Arena (src/transport-select.ts):
// - direct (the default): with BGA_USERNAME and BGA_PASSWORD set, this process
//   signs in to BGA itself on the first call and keeps the session cookies;
// - bridge (the fallback, without them): every request rides the user's
//   signed-in boardgamearena.com tab, relayed through the ContextMint Bridge
//   browser extension over the shared fetchproxy concentrator port (BGA_WS_PORT,
//   else FETCHPROXY_WS_PORT, else FETCHPROXY_DEFAULT_PORT 37149).
//
// Boot: build the transport + client once (outside runMcp — its factory runs
// per served connection), start() it BEFORE stdio connects (the bridge loads
// its identity), then serve. There is no required config: a failed sign-in or a
// signed-out browser surfaces on the first call, not at boot.
import { readPortEnv, runMcp } from '@chrischall/mcp-utils';
import { FETCHPROXY_DEFAULT_PORT } from '@chrischall/mcp-utils/fetchproxy';
import { BgaClient } from './client.js';
import { FetchproxyTransport } from './transport-fetchproxy.js';
import { DirectTransport } from './transport-direct.js';
import { readCredentials } from './transport-select.js';
import { createSessionCache } from './session-cache.js';
import { loadLocalEnv } from './local-env.js';
import { CORE_REGISTRARS } from './core-tools.js';
import { loadPlugins } from './plugin-host/loader.js';
import { activatePlugins } from './plugin-host/registry.js';
import { registerPluginTools } from './plugin-host/tools.js';
import { VERSION } from './version.js';
import { SERVER_INSTRUCTIONS } from './instructions.js';

// Running from a clone, a git-ignored .env in the repo root can hold BGA_USERNAME /
// BGA_PASSWORD (real env vars win). Read it before any BGA_* setting is.
await loadLocalEnv(import.meta.url);

// Game plugins: the built-ins plus any .js/.mjs in BGA_PLUGINS_DIR (default
// ~/.boardgamearena-mcp/plugins). A bad plugin is skipped with a stderr warning.
activatePlugins(await loadPlugins());

const credentials = readCredentials();
// No fallback: unset lets @fetchproxy/server apply FETCHPROXY_WS_PORT, then its 37149 default.
const port = readPortEnv('BGA_WS_PORT');
const shownPort = port ?? readPortEnv('FETCHPROXY_WS_PORT', FETCHPROXY_DEFAULT_PORT);
const transport = credentials
  ? // The signed-in cookies are saved across restarts (BGA_SESSION_CACHE=false turns that off).
    new DirectTransport({ credentials, version: VERSION, persistence: createSessionCache(credentials) })
  : new FetchproxyTransport({ port, version: VERSION });
const how = credentials
  ? 'signs in to Board Game Arena directly with BGA_USERNAME / BGA_PASSWORD (no browser needed).'
  : `fetchproxy bridge on 127.0.0.1:${shownPort}. Install ContextMint Bridge ` +
    '(https://github.com/nullnet-app/contextmint-bridge) and sign in to https://boardgamearena.com in that ' +
    'browser, or set BGA_USERNAME / BGA_PASSWORD to sign in directly.';
const client = new BgaClient({ transport });
await client.start();

await runMcp({
  name: 'boardgamearena-mcp',
  version: VERSION,
  instructions: SERVER_INSTRUCTIONS,
  deps: client,
  // The core tools first, then the plugins' typed tools: a plugin tool that still clashes with
  // a name already registered is the one skipped (with a warning), never a core tool.
  tools: [
    ...CORE_REGISTRARS.map((r) => (server: Parameters<typeof r>[0]) => r(server, client)),
    (server) => registerPluginTools(server, client),
  ],
  banner:
    `[boardgamearena-mcp] v${VERSION} — ${how} Outside assistance in RANKED Board Game Arena games breaks BGA rules: use it at friendly / ` +
    'unranked tables. This project was developed and is maintained by AI (Claude). Use at your own discretion.',
  shutdown: { onSignal: () => client.close() },
});
