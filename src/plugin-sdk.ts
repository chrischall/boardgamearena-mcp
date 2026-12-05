// The game-plugin SDK: the whole surface a game plugin may use (docs/PLUGINS.md).
//
// A plugin is one file per game whose default export is a `GamePlugin` object, or
// a function `(sdk) => GamePlugin` that receives this module's runtime exports.
// Built-in plugins (src/plugins/*.ts) import from here directly; a plugin dropped
// into the plugins directory cannot resolve this package's modules (the server
// ships as one bundle), so it takes the factory form and uses the `sdk` argument.
// Everything else in the package is private: a plugin never imports it.
//
// Versioned: `apiVersion` must equal PLUGIN_API_VERSION. A breaking change to
// this file bumps it, and plugins written for another version are skipped.

import type { CallToolResult, ServerContext } from '@modelcontextprotocol/server';
import type { z } from 'zod';
import type { BgaClient, QueryValue } from './client.js';
import type { gatedMove } from './tools/gate.js';
import type { MovePlan } from './tools/moves.js';
import type { Rec } from './records.js';

export { McpToolError, confirmTokenParam, minifiedResult } from '@chrischall/mcp-utils';
export { z } from 'zod';
export { phpAssoc } from './client.js';
export { isRanked, stateName, tableUrl, turnOf } from './tables.js';
export { RANKED_RULE, RANKED_WARNING, bgaResult } from './view.js';
export { FRAMEWORK_DERIVED, GATE, asRec, rankedNote, refuseIfNotMyTurn, stateNote, str } from './tools/moves.js';
export { tableIdArg } from './tools/common.js';
export type { CallToolResult, MovePlan, QueryValue };

/** What a tool answers: a result, or (from a move's first call) the confirm gate's preview. */
export type ToolResult = Awaited<ReturnType<typeof gatedMove>>;

/** The plugin interface version this server speaks. */
export const PLUGIN_API_VERSION = 1;

/** One game action, as the game's own BGA client sends it. */
export interface ActionSpec {
  /** The action name (`<action>.html`). */
  name: string;
  /** Argument name → what to send (empty when it takes none; a meaning starting "optional" may be left out). */
  args: Record<string, string>;
  /** A whole live game saw it work. Unverified actions keep MOVE_CAVEAT in every move preview. */
  verified: boolean;
  /** The tool that sends it: one of the plugin's typed tools, or 'bga_perform_action'. */
  tool: string;
  /** The state(s) it is played in. */
  states?: string[];
}

/** What an advisor is given: the table as the seat to act sees it. */
export interface PlayContext {
  gd: Rec;
  /** The seat the move is for: the user, or the hot-seat seat to act. */
  actor: string;
  tableId: string;
}

/** An advisor's move for the pending decision. */
export interface Recommendation {
  action: string;
  args: Record<string, QueryValue>;
  /** The move in words, e.g. "Play card 37". */
  label: string;
  why: string;
  /** More for the preview (dice, rows, odds). */
  preview?: Rec;
}

/** A move for `kit.send`: the gate fills in the tool, the game label and the table's ranked status. */
export interface SendMove {
  action: string;
  summary: string;
  plan: MovePlan;
  gameArgs: Record<string, QueryValue>;
  preview: Rec;
  /** The tool call's arguments, bound into the confirm token. */
  args: Rec;
  confirmToken: string | undefined;
  /** What to read after the move is sent (default: bga_get_game_state). */
  next?: string;
}

/** What a plugin tool's handler is given, besides its arguments. */
export interface ToolKit {
  /** The signed-in session (for reads the kit does not cover). */
  client: BgaClient;
  ctx: ServerContext;
  /** This tool's name. */
  tool: string;
  /** Read a table of this plugin's game for a move (refuses another game). Plays a hot-seat seat when it is to act. */
  read(tableId: number): Promise<MovePlan>;
  /** Send one action through the shared confirm gate (preview + confirmToken first). */
  send(move: SendMove): Promise<ToolResult>;
  /** Play this plugin's advisor's move (refused on ranked tables), like bga_play_recommended. */
  playRecommended(tableId: number, confirmToken: string | undefined): Promise<ToolResult>;
}

/**
 * A typed tool a plugin adds. The framework registers it: annotations follow `kind`, a move gets
 * `confirmToken` and the confirm-flow sentence, and every description gets RANKED_WARNING when the
 * plugin left it out.
 *   move   a confirm-gated write (send through kit.send / kit.playRecommended)
 *   advice a read of a table (read-only, reaches BGA)
 *   calc   pure maths on what the caller gives (read-only, makes no request)
 */
export interface PluginTool<S extends z.ZodRawShape = z.ZodRawShape> {
  /** `bga_<lowercase, digits, _>`. */
  name: string;
  title: string;
  kind: 'move' | 'advice' | 'calc';
  description: string;
  /** The answer quotes player-written text: the description gets the untrusted-content suffix. */
  untrusted?: boolean;
  /** Words a person says for it (lowercased; at most 8 of at most 40 characters are kept). */
  aliases?: string[];
  /** The input, as a zod shape built with this SDK's `z` (a move's confirmToken is added). */
  input: S;
  handler: (args: z.infer<z.ZodObject<S>> & { confirmToken?: string }, kit: ToolKit) => Promise<ToolResult> | ToolResult;
}

/** A game plugin: everything this server knows about one game. */
export interface GamePlugin {
  apiVersion: typeof PLUGIN_API_VERSION;
  /** The BGA game name, as in its URLs (e.g. "heat"). */
  game: string;
  label: string;
  actions: ActionSpec[];
  /** Facts about the game's data a player of it needs (field meanings, ids versus numbers). */
  notes: string[];
  /** The position decoded from gamedatas, for the seat it was read as (`actor`); bga_get_game_state's game_view. */
  position?: (gd: Rec, actor: string | undefined) => unknown;
  /** The advisor: the move for the pending decision, as the seat to act (throws when there is none). */
  recommend?: (c: PlayContext) => Recommendation;
  /** Arguments the game needs that the server can fill in from the table (given ones win). */
  fillArgs?: (gd: Rec, action: string, args: Record<string, QueryValue>) => Record<string, QueryValue>;
  tools?: PluginTool[];
}

/** The runtime SDK a factory plugin receives: this module's exports. */
export type PluginSdk = typeof import('./plugin-sdk.js');

/** Identity helpers that only add type checking. */
export const definePlugin = (p: GamePlugin): GamePlugin => p;
export const defineTool = <S extends z.ZodRawShape>(t: PluginTool<S>): PluginTool => t as unknown as PluginTool;
