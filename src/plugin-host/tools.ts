// Registers every active plugin's typed tools. The framework, not the plugin,
// owns the rules: annotations follow the tool's kind, a move gets confirmToken
// and the confirm-flow sentence, every description carries RANKED_WARNING
// (CLAUDE.md, owner decision 2026-12-01), and context-group hints are derived.
// A plugin tool that fails to register is skipped with a warning on stderr.

import { CONFIRM_FLOW_SENTENCE, confirmTokenParam, toolAnnotations } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { BgaClient } from '../client.js';
import type { GamePlugin, PluginTool, ToolKit } from '../plugin-sdk.js';
import { gatedMove } from '../tools/gate.js';
import { bgaMeta } from '../tools/hints.js';
import { readAnnotations } from '../tools/common.js';
import { GATE, moveAnnotations, readGameTable } from '../tools/moves.js';
import { playRecommended } from '../tools/play.js';
import { RANKED_WARNING, untrustedDescription } from '../view.js';
import { plugins } from './registry.js';

/** The description as served: the plugin's, plus RANKED_WARNING / the confirm flow where it left them out. */
export function pluginToolDescription(t: Pick<PluginTool, 'description' | 'kind' | 'untrusted'>): string {
  let d = t.description.trim();
  if (!d.includes(RANKED_WARNING)) d = `${d} ${RANKED_WARNING}`;
  if (t.kind === 'move' && !d.includes(CONFIRM_FLOW_SENTENCE)) d = `${d} ${GATE}`;
  return t.untrusted ? untrustedDescription(d) : d;
}

const annotationsFor = (t: PluginTool) =>
  t.kind === 'move'
    ? moveAnnotations(t.title)
    : t.kind === 'advice'
      ? readAnnotations(t.title)
      : toolAnnotations({ title: t.title, readOnly: true, idempotent: true, openWorld: false });

/** Hint aliases as the host accepts them: lowercase, at most 8, each at most 40 characters. */
const aliasesOf = (t: PluginTool) => {
  const a = [...new Set((t.aliases ?? []).map((s) => s.trim().toLowerCase()).filter((s) => s && s.length <= 40))].slice(0, 8);
  return a.length > 0 ? { aliases: a } : {};
};

export function registerPluginTools(server: McpServer, client: BgaClient, list: readonly GamePlugin[] = plugins()): void {
  for (const p of list) {
    for (const t of p.tools ?? []) {
      const shape = t.kind === 'move' && !('confirmToken' in t.input) ? { ...t.input, confirmToken: confirmTokenParam } : t.input;
      try {
        server.registerTool(
          t.name,
          {
            title: t.title,
            description: pluginToolDescription(t),
            annotations: annotationsFor(t),
            _meta: bgaMeta(t.kind === 'move' ? 'change' : 'lookup', aliasesOf(t)),
            inputSchema: z.object(shape),
          },
          async (args, ctx) => {
            const kit: ToolKit = {
              client,
              ctx,
              tool: t.name,
              read: (tableId) => readGameTable(client, tableId, { name: p.game, label: p.label }),
              send: (m) =>
                gatedMove(client, ctx, { ...m, next: m.next ?? 'Read the new position with bga_get_game_state.', tool: t.name, gameLabel: p.label }),
              playRecommended: (tableId, confirmToken) =>
                playRecommended(client, ctx, { tool: t.name, tableId, confirmToken, game: p.game }),
            };
            return t.handler(args as Parameters<PluginTool['handler']>[0], kit);
          },
        );
      } catch (e) {
        process.stderr.write(`[boardgamearena-mcp] plugin ${p.game}: tool ${t.name} skipped: ${(e as Error).message}\n`);
      }
    }
  }
}
