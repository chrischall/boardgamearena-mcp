// The active game plugins: what every generic tool iterates. It starts as the
// built-ins (src/plugins/*.ts, through the generated index); at boot index.ts
// replaces it with the built-ins plus the plugins directory's (./loader.ts).
// One process serves one plugin set, so this is module state.

import type { ActionSpec, GamePlugin } from '../plugin-sdk.js';
import { BUILTIN_PLUGINS } from './builtins.generated.js';

let active = new Map<string, GamePlugin>(BUILTIN_PLUGINS.map((p) => [p.game, p]));

/** Replace the active plugins (later entries win on a shared game). Returns the previous list. */
export function activatePlugins(list: readonly GamePlugin[]): GamePlugin[] {
  const previous = [...active.values()];
  active = new Map(list.map((p) => [p.game, p]));
  return previous;
}

export const plugins = (): GamePlugin[] => [...active.values()];

export const gameModule = (game: string): GamePlugin | undefined => active.get(game);

export const actionSpec = (game: string, action: string): ActionSpec | undefined =>
  active.get(game)?.actions.find((a) => a.name === action);

/** The tools that send a game's actions, in the order its actions are listed. */
export const typedTools = (p: GamePlugin): string[] => [...new Set(p.actions.map((a) => a.tool))];

/** The games with an advisor, by BGA name. */
export const advisedGames = (): string[] => plugins().filter((p) => p.recommend).map((p) => p.game);
