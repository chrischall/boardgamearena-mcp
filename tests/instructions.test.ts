import { createTestHarness } from '@chrischall/mcp-utils/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SERVER_INSTRUCTIONS } from '../src/instructions.js';
import { RANKED_RULE, RANKED_WARNING } from '../src/view.js';
import { ALL_REGISTRARS, harnessFor, makeClient } from './helpers.js';

/**
 * The server's MCP instructions (sent once, at initialize) carry the ranked-play rule in full and
 * the turn loop; the tool descriptions keep only a short ranked tag, because some clients (mcp-host's
 * aggregate connector) drop server instructions and the rule must still reach the model.
 */

/** Every tool that carried the full ranked-play sentence before it moved into the instructions. */
const RANKED_TOOLS = [
  'bga_get_game_state', 'bga_game_actions', 'bga_search_game_code', 'bga_play_recommended', 'bga_game_data',
  'bga_perform_action', 'bga_wait_for_turn', 'bga_find_tables', 'bga_create_table', 'bga_join_table',
  'bga_start_table', 'bga_accept_game_start', 'bga_leave_table', 'bga_cantstop_advise', 'bga_cantstop_choose_dice',
  'bga_cantstop_continue', 'bga_cantstop_confirm_bust', 'bga_cantstop_play_recommended', 'bga_downforce_bid',
  'bga_downforce_play_speed_card', 'bga_downforce_move_car', 'bga_downforce_decline_move', 'bga_downforce_choose',
  'bga_pickomino_advise', 'bga_pickomino_roll', 'bga_pickomino_take_die', 'bga_pickomino_take_tile',
  'bga_pickomino_play_recommended', 'bga_sechsnimmt_advise', 'bga_sechsnimmt_play_card', 'bga_sechsnimmt_take_row',
  'bga_sechsnimmt_play_recommended',
];

interface Tool { name: string; description?: string }
let tools: Tool[];
let h: Awaited<ReturnType<typeof harnessFor>>;
beforeAll(async () => {
  h = await harnessFor();
  tools = (await h.harness.client.listTools()).tools as Tool[];
});
afterAll(async () => {
  await h?.harness.close();
});

describe('server instructions', () => {
  it('carry the ranked-play rule in full', () => {
    expect(SERVER_INSTRUCTIONS).toContain(RANKED_RULE);
  });

  it('stay short', () => {
    expect(SERVER_INSTRUCTIONS.length).toBeLessThan(1500);
  });

  it('name only registered tools', () => {
    const named = [...new Set(SERVER_INSTRUCTIONS.match(/\bbga_[a-z0-9_]+/g) ?? [])];
    expect(named.length).toBeGreaterThan(5);
    const registered = new Set(tools.map((t) => t.name));
    expect(named.filter((n) => !registered.has(n))).toEqual([]);
  });

  it('reach a client through initialize', async () => {
    const { client } = makeClient();
    const harness = await createTestHarness((s) => {
      for (const r of ALL_REGISTRARS) r(s, client);
    }, { instructions: SERVER_INSTRUCTIONS });
    try {
      expect(harness.client.getInstructions()).toBe(SERVER_INSTRUCTIONS);
    } finally {
      await harness.close();
    }
  });
});

describe('ranked tag on tool descriptions', () => {
  it('is a short tag, not the full rule', () => {
    expect(RANKED_WARNING.length).toBeLessThan(75);
    expect(RANKED_WARNING).not.toBe(RANKED_RULE);
    expect(RANKED_WARNING).toMatch(/ranked/i);
    expect(RANKED_WARNING).toMatch(/cheating/i);
  });

  it('is on every tool that carried the full rule', () => {
    const byName = new Map(tools.map((t) => [t.name, t.description ?? '']));
    expect(RANKED_TOOLS.filter((n) => !byName.has(n))).toEqual([]);
    expect(RANKED_TOOLS.filter((n) => !byName.get(n)!.includes(RANKED_WARNING))).toEqual([]);
  });

  it('replaces the full rule in descriptions', () => {
    expect(tools.filter((t) => t.description?.includes(RANKED_RULE)).map((t) => t.name)).toEqual([]);
  });
});
