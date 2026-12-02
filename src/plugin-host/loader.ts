// Finding, validating and combining game plugins.
//
// Built-ins come from the generated index; any .js / .mjs file in the plugins
// directory (BGA_PLUGINS_DIR, default ~/.boardgamearena-mcp/plugins) is
// imported at startup. Its default export is a GamePlugin or a function
// `(sdk) => GamePlugin`. A file that fails to import, throws, or does not
// validate is skipped with a warning on stderr: a bad plugin never stops the
// server (stdout is the JSON-RPC channel, so nothing is written there).

import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import * as SDK from '../plugin-sdk.js';
import type { GamePlugin } from '../plugin-sdk.js';
import { BUILTIN_PLUGINS } from './builtins.generated.js';
import { coreToolNames } from '../core-tools.js';

export const PLUGINS_DIR_ENV = 'BGA_PLUGINS_DIR';

export type Warn = (message: string) => void;

const stderrWarn: Warn = (m) => process.stderr.write(`[boardgamearena-mcp] ${m}\n`);

/** Where dropped-in plugins live: BGA_PLUGINS_DIR, else ~/.boardgamearena-mcp/plugins. */
export function pluginsDir(env: Record<string, string | undefined> = process.env): string {
  const set = env[PLUGINS_DIR_ENV]?.trim();
  // An .mcpb install passes an unset user_config entry through as its literal `${user_config.…}`.
  return set && !set.startsWith('${') ? set : join(homedir(), '.boardgamearena-mcp', 'plugins');
}

const GAME = /^[a-z0-9_]+$/;
const TOOL = /^bga_[a-z0-9_]+$/;
const IDENT = /^\w+$/;
const KINDS = ['move', 'advice', 'calc'];

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/** What is wrong with a plugin object (empty when it is a valid GamePlugin). */
export function validatePlugin(p: unknown): string[] {
  if (!isRec(p)) return ['the default export is not an object (or a function returning one)'];
  const out: string[] = [];
  if (p.apiVersion !== SDK.PLUGIN_API_VERSION) {
    out.push(`it was written for plugin API version ${String(p.apiVersion)}; this server speaks ${SDK.PLUGIN_API_VERSION}`);
  }
  if (typeof p.game !== 'string' || !GAME.test(p.game)) out.push('`game` must be the BGA game name (lowercase letters, digits, _)');
  if (!isStr(p.label)) out.push('`label` must be a non-empty string');
  if (!Array.isArray(p.actions)) out.push('`actions` must be a list');
  else {
    p.actions.forEach((a: unknown, i) => {
      const at = `actions[${i}]`;
      if (!isRec(a)) return void out.push(`${at} is not an object`);
      if (typeof a.name !== 'string' || !IDENT.test(a.name)) out.push(`${at}.name must be an identifier`);
      if (!isRec(a.args) || !Object.values(a.args).every((v) => typeof v === 'string')) {
        out.push(`${at}.args must map each argument name to a string`);
      }
      if (typeof a.verified !== 'boolean') out.push(`${at}.verified must be true or false`);
      if (typeof a.tool !== 'string' || !TOOL.test(a.tool)) out.push(`${at}.tool must name a bga_ tool`);
      if (a.states !== undefined && !(Array.isArray(a.states) && a.states.every((s) => typeof s === 'string'))) {
        out.push(`${at}.states must be a list of strings`);
      }
    });
  }
  if (!Array.isArray(p.notes) || !p.notes.every((n) => typeof n === 'string')) out.push('`notes` must be a list of strings');
  for (const f of ['position', 'recommend', 'fillArgs']) {
    if (p[f] !== undefined && typeof p[f] !== 'function') out.push(`\`${f}\` must be a function`);
  }
  if (p.tools !== undefined) {
    if (!Array.isArray(p.tools)) out.push('`tools` must be a list');
    else {
      p.tools.forEach((t: unknown, i) => {
        const at = `tools[${i}]`;
        if (!isRec(t)) return void out.push(`${at} is not an object`);
        const name = typeof t.name === 'string' ? t.name : '';
        if (!TOOL.test(name)) out.push(`${at}.name "${name}" must be bga_ followed by lowercase letters, digits or _`);
        if (!isStr(t.title)) out.push(`${at}.title must be a non-empty string`);
        if (!isStr(t.description)) out.push(`${at}.description must be a non-empty string`);
        if (!KINDS.includes(t.kind as string)) out.push(`${at}.kind must be one of ${KINDS.join(', ')}`);
        if (typeof t.handler !== 'function') out.push(`${at}.handler must be a function`);
        if (!isRec(t.input) || !Object.values(t.input).every((v) => v instanceof z.ZodType)) {
          out.push(`${at}.input must be a zod shape built with the sdk's z`);
        }
        if (t.aliases !== undefined && !(Array.isArray(t.aliases) && t.aliases.every((a) => typeof a === 'string'))) {
          out.push(`${at}.aliases must be a list of strings`);
        }
      });
    }
  }
  return out;
}

/** Import every .js / .mjs plugin in `dir` (sorted by file name); invalid ones are skipped with a warning. */
export async function loadPluginDir(dir: string, warn: Warn = stderrWarn): Promise<GamePlugin[]> {
  if (!existsSync(dir)) return [];
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => /\.m?js$/.test(f)).sort();
  } catch (e) {
    warn(`plugins directory ${dir} is unreadable: ${(e as Error).message}`);
    return [];
  }
  const found: GamePlugin[] = [];
  for (const f of files) {
    try {
      const mod = (await import(pathToFileURL(join(dir, f)).href)) as { default?: unknown };
      if (mod.default === undefined) throw new Error('it has no default export');
      const p = typeof mod.default === 'function' ? await (mod.default as (sdk: typeof SDK) => unknown)(SDK) : mod.default;
      const problems = validatePlugin(p);
      if (problems.length > 0) throw new Error(problems.join('; '));
      found.push(p as GamePlugin);
    } catch (e) {
      warn(`plugin ${f} skipped: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return found;
}

/**
 * The built-ins with the dropped-in plugins on top: a dropped-in plugin for a built-in's game
 * replaces it (typed tools included). A plugin with a tool named like a core tool (`reserved`, by
 * default every tool the core registrars serve), or whose tool name an earlier plugin already uses,
 * is skipped with a warning: registering it would make the server's registerTool throw at boot.
 */
export function resolvePlugins(
  builtins: readonly GamePlugin[],
  dropped: readonly GamePlugin[],
  warn: Warn = stderrWarn,
  reserved: ReadonlySet<string> = coreToolNames(),
): GamePlugin[] {
  const byGame = new Map<string, GamePlugin>(builtins.map((p) => [p.game, p]));
  const builtin = new Set(byGame.keys());
  for (const p of dropped) {
    if (builtin.has(p.game)) warn(`plugin ${p.game} overrides the built-in ${p.game}`);
    else if (byGame.has(p.game)) warn(`plugin ${p.game} replaces an earlier plugin for the same game`);
    byGame.set(p.game, p);
  }
  const taken = new Map<string, string>();
  const out: GamePlugin[] = [];
  for (const p of byGame.values()) {
    const core = (p.tools ?? []).map((t) => t.name).find((n) => reserved.has(n));
    if (core) {
      warn(`plugin ${p.game} skipped: its tool ${core} is a core tool of this server; give it another name`);
      continue;
    }
    const clash = (p.tools ?? []).map((t) => t.name).find((n) => taken.has(n));
    if (clash) {
      warn(`plugin ${p.game} skipped: its tool ${clash} is already registered by ${taken.get(clash)}`);
      continue;
    }
    for (const t of p.tools ?? []) taken.set(t.name, p.game);
    out.push(p);
  }
  return out;
}

/** Everything to activate at boot: the built-ins plus the plugins directory's. */
export async function loadPlugins(o: { env?: Record<string, string | undefined>; warn?: Warn } = {}): Promise<GamePlugin[]> {
  const warn = o.warn ?? stderrWarn;
  return resolvePlugins(BUILTIN_PLUGINS, await loadPluginDir(pluginsDir(o.env), warn), warn);
}
