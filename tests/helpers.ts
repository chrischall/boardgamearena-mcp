import { createTestHarness } from '@chrischall/mcp-utils/test';
import { BgaClient } from '../src/client.js';
import type { BgaTransport, BridgeProbeResult, BridgeStatus, FetchInit, FetchResult } from '../src/transport.js';
import { registerHealthcheckTools } from '../src/tools/healthcheck.js';
import { registerTableTools } from '../src/tools/tables.js';
import { registerCantStopTools } from '../src/tools/cantstop.js';
import { registerPickominoTools } from '../src/tools/pickomino.js';
import { registerDownforceTools } from '../src/tools/downforce.js';
import { registerSechsnimmtTools } from '../src/tools/sechsnimmt.js';
import { registerGameActionsTool } from '../src/tools/game-actions.js';
import { registerGameRulesTool } from '../src/tools/game-rules.js';
import { registerPlayTool } from '../src/tools/play.js';
import { registerGameDataTool } from '../src/tools/game-data.js';
import { registerPerformActionTool } from '../src/tools/perform-action.js';
import { registerAutoplayTools } from '../src/tools/autoplay.js';

/** Synthetic values only — never a real token or account id. */
export const TOKEN = 'SynthTok0123456';
export const USER_ID = '1000001';
export const ORIGIN = 'https://boardgamearena.com';

/** A signed-in page carries the request token and the user id in inline script. */
export const SIGNED_IN_PAGE =
  `<html><head><script>var bgaConfig = { requestToken: '${TOKEN}', 'user_id': '${USER_ID}', ` +
  `'current_player_name': 'PlayerOne' };</script></head><body></body></html>`;

/** A signed-out page: same shell, no token. */
export const SIGNED_OUT_PAGE = '<html><head><script>var bgaConfig = { };</script></head><body>Log in</body></html>';

type Handler = (init: FetchInit) => Partial<FetchResult> | unknown;

/**
 * A scripted transport. `routes` maps a path (exact, or the path without its
 * query) to a JSON-able body, a raw `{status, body, url}`, or a function of the
 * request. `/gameinprogress` answers the signed-in page unless overridden.
 * Every request is recorded in `calls`.
 */
export class StubTransport implements BgaTransport {
  calls: FetchInit[] = [];
  constructor(public routes: Record<string, unknown | Handler> = {}) {}
  async start(): Promise<void> {}
  async close(): Promise<void> {}
  status(): BridgeStatus {
    return {} as BridgeStatus;
  }
  async runProbe(fetchFn: (path: string) => Promise<unknown>, probePath: string): Promise<BridgeProbeResult> {
    await fetchFn(probePath);
    return { ok: true } as unknown as BridgeProbeResult;
  }
  async fetch(init: FetchInit): Promise<FetchResult> {
    this.calls.push(init);
    const bare = init.path.split('?')[0]!;
    const route = init.path in this.routes ? this.routes[init.path] : this.routes[bare];
    const url = `${ORIGIN}${init.path}`;
    if (route === undefined) {
      if (bare === '/gameinprogress') return { status: 200, body: SIGNED_IN_PAGE, url };
      return { status: 404, body: '<html>Not found</html>', url };
    }
    const r = typeof route === 'function' ? (route as Handler)(init) : route;
    const keys = r && typeof r === 'object' && !Array.isArray(r) ? Object.keys(r) : [];
    if (keys.length > 0 && keys.every((k) => k === 'status' || k === 'body' || k === 'url')) {
      const fr = r as Partial<FetchResult>;
      return { status: fr.status ?? 200, body: fr.body ?? '', url: fr.url ?? url };
    }
    return { status: 200, body: typeof r === 'string' ? r : JSON.stringify(r), url };
  }
  /** XHR calls only (the token-page reads filtered out). */
  get apiCalls(): FetchInit[] {
    return this.calls.filter((c) => !c.path.startsWith('/gameinprogress'));
  }
}

/** Public game-code files by URL (x.boardgamearena.net); any other URL answers 404. Every URL asked is recorded. */
export function stubCode(files: Record<string, string> = {}) {
  const asked: string[] = [];
  const codeFetch = async (url: string) => {
    asked.push(url);
    return url in files ? { status: 200, body: files[url]! } : { status: 404, body: '' };
  };
  return { asked, codeFetch };
}

export function makeClient(routes: Record<string, unknown> = {}, code: Record<string, string> = {}) {
  const transport = new StubTransport(routes);
  const codeStub = stubCode(code);
  const client = new BgaClient({ transport, codeFetch: codeStub.codeFetch });
  return { transport, client, codeAsked: codeStub.asked };
}

export const ALL_REGISTRARS = [
  registerHealthcheckTools,
  registerTableTools,
  registerCantStopTools,
  registerPickominoTools,
  registerDownforceTools,
  registerSechsnimmtTools,
  registerGameActionsTool,
  registerGameRulesTool,
  registerPlayTool,
  registerGameDataTool,
  registerPerformActionTool,
  registerAutoplayTools,
];

export async function harnessFor(routes: Record<string, unknown> = {}, code: Record<string, string> = {}) {
  const { transport, client, codeAsked } = makeClient(routes, code);
  const harness = await createTestHarness((s) => {
    for (const r of ALL_REGISTRARS) r(s, client);
  });
  return { transport, client, harness, codeAsked };
}

/** The success envelope BGA wraps every XHR answer in. */
export const ok = (data: unknown) => ({ status: 1, data });

/** The text payload of a tool result, parsed as JSON. */
export function payload(result: unknown): Record<string, unknown> {
  const r = result as { content: Array<{ type: string; text: string }> };
  return JSON.parse(r.content[0]!.text) as Record<string, unknown>;
}
