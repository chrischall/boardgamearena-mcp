import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectMintHintContract, mintHintReport, type ListedTool } from '@chrischall/mcp-utils/test';
import { harnessFor } from './helpers.js';

/**
 * Context-group hints (`_meta.mint`), read off the served `tools/list` — what a host sees. The
 * host contract (shape, vocabulary, canonical only on a read-only whats-* read, aliases) is the
 * kit's expectMintHintContract; this file keeps the decisions: group `work`, like the fleet's
 * other game MCP (warapp-mcp), and the intent table below.
 */
/** The intent every tool declares — this table is the assertion. */
const EXPECTED_INTENT: Record<string, string> = {
  bga_list_tables: 'whats-new',
  bga_get_table: 'lookup',
  bga_get_game_state: 'lookup',
  bga_get_history: 'lookup',
  bga_game_actions: 'lookup',
  bga_game_data: 'lookup',
  bga_search_game_code: 'lookup',
  bga_game_rules: 'lookup',
  bga_cantstop_advise: 'lookup',
  bga_cantstop_play_recommended: 'change',
  bga_wait_for_turn: 'lookup',
  bga_cantstop_choose_dice: 'change',
  bga_cantstop_continue: 'change',
  bga_cantstop_confirm_bust: 'change',
  bga_pickomino_advise: 'lookup',
  bga_pickomino_roll: 'change',
  bga_pickomino_take_die: 'change',
  bga_pickomino_take_tile: 'change',
  bga_pickomino_play_recommended: 'change',
  bga_downforce_bid: 'change',
  bga_downforce_play_speed_card: 'change',
  bga_downforce_move_car: 'change',
  bga_downforce_decline_move: 'change',
  bga_downforce_choose: 'change',
  bga_sechsnimmt_advise: 'lookup',
  bga_sechsnimmt_play_card: 'change',
  bga_sechsnimmt_take_row: 'change',
  bga_sechsnimmt_play_recommended: 'change',
  bga_perform_action: 'change',
  bga_play_recommended: 'change',
  bga_whoami: 'lookup',
  bga_find_tables: 'lookup',
  bga_create_table: 'change',
  bga_join_table: 'change',
  bga_start_table: 'change',
  bga_accept_game_start: 'change',
  bga_leave_table: 'change',
  bga_get_chat: 'lookup',
  bga_send_chat: 'change',
};

let h: Awaited<ReturnType<typeof harnessFor>>;
let tools: ListedTool[];

beforeAll(async () => {
  h = await harnessFor();
  tools = (await h.harness.client.listTools()).tools as ListedTool[];
});
afterAll(async () => {
  await h?.harness.close();
});

/** {intent: [tool names]} from the table above, the shape mintHintReport answers in. */
function byIntent(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [name, intent] of Object.entries(EXPECTED_INTENT)) (out[intent] ??= []).push(name);
  for (const names of Object.values(out)) names.sort();
  return out;
}

describe('_meta.mint on tools/list', () => {
  it('meets the host contract: every tool but the healthcheck hinted, all in the work group', () => {
    expectMintHintContract(tools, { prefix: 'bga', domain: 'work' });
  });

  it('declares exactly the intent table', () => {
    const report = mintHintReport(tools, { prefix: 'bga', domain: 'work' });
    const sorted = Object.fromEntries(Object.entries(report.byIntent).map(([k, v]) => [k, [...v].sort()]));
    expect(sorted).toEqual(byIntent());
  });

  it("one canonical read: bga_list_tables answers what's new (whose turn), with no subject or range, and offers view brief", () => {
    expect(mintHintReport(tools, { prefix: 'bga', domain: 'work' }).canonical).toEqual(['bga_list_tables']);
    const t = tools.find((x) => x.name === 'bga_list_tables')!;
    expect(t._meta?.mint).not.toHaveProperty('subject');
    // Standing: it answers with the tables in play now, whatever days were asked about.
    expect(t._meta?.mint).not.toHaveProperty('when');
    expect((t.inputSchema?.properties?.view as { enum?: string[] } | undefined)?.enum).toContain('brief');
  });
});
