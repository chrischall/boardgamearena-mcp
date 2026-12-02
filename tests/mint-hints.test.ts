import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { harnessFor } from './helpers.js';

/**
 * Context-group hints (`_meta.mint`, mcp-host spec 2026-11-03 D4), read off
 * the served `tools/list` — what a host sees. Group: `work`, like the fleet's
 * other game MCP (warapp-mcp).
 */
const DOMAINS = ['school', 'home', 'work', 'family', 'health', 'money', 'travel', 'food'];
const INTENTS = ['whats-new', 'whats-due', 'whats-on', 'lookup', 'turn-on-off', 'send', 'change', 'other'];
const KEYS = ['domain', 'intent', 'canonical', 'subject', 'when', 'aliases'];
const CANONICAL_INTENTS = ['whats-new', 'whats-due', 'whats-on'];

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
};

interface Tool {
  name: string;
  _meta?: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean };
  inputSchema: { properties?: Record<string, { enum?: unknown[] }> };
}
type Mint = Record<string, unknown>;

let h: Awaited<ReturnType<typeof harnessFor>>;
let tools: Tool[];
const mintOf = (t: Tool) => t._meta?.mint as Mint | undefined;

beforeAll(async () => {
  h = await harnessFor();
  tools = (await h.harness.client.listTools()).tools as unknown as Tool[];
});
afterAll(async () => {
  await h?.harness.close();
});

describe('_meta.mint on tools/list', () => {
  it('hints every served tool except the healthcheck, and names each one here', () => {
    const hinted = tools.filter((t) => !t.name.endsWith('_healthcheck'));
    expect(hinted.map((t) => t.name).sort()).toEqual(Object.keys(EXPECTED_INTENT).sort());
    expect(tools.filter((t) => !mintOf(t)).map((t) => t.name)).toEqual(['bga_healthcheck']);
  });

  it.each(Object.entries(EXPECTED_INTENT))('%s is in the work group with intent %s', (name, intent) => {
    const mint = mintOf(tools.find((t) => t.name === name)!);
    expect(mint?.domain).toBe('work');
    expect(mint?.intent).toBe(intent);
  });

  it('every hint is shaped per the host contract', () => {
    for (const t of tools) {
      const mint = mintOf(t);
      if (!mint) continue;
      const props = t.inputSchema.properties ?? {};
      expect(Object.keys(mint).filter((k) => !KEYS.includes(k)), t.name).toEqual([]);
      expect(DOMAINS, t.name).toContain(mint.domain);
      expect(INTENTS, t.name).toContain(mint.intent);
      if ('canonical' in mint) {
        expect(mint.canonical, t.name).toBe(true);
        expect(t.annotations?.readOnlyHint, t.name).toBe(true);
        expect(CANONICAL_INTENTS, t.name).toContain(mint.intent);
      }
      if ('subject' in mint) expect(props, t.name).toHaveProperty(String(mint.subject));
      if ('aliases' in mint) {
        const aliases = mint.aliases as string[];
        expect(aliases.length, t.name).toBeGreaterThan(0);
        expect(aliases.length, t.name).toBeLessThanOrEqual(8);
        for (const a of aliases) {
          expect(a.length, t.name).toBeLessThanOrEqual(40);
          expect(a, t.name).toBe(a.toLowerCase());
        }
      }
    }
  });

  it('one canonical read: bga_list_tables answers what\'s new (whose turn), with no subject', () => {
    const canonical = tools.filter((t) => mintOf(t)?.canonical === true);
    expect(canonical.map((t) => [t.name, mintOf(t)!.intent])).toEqual([['bga_list_tables', 'whats-new']]);
    for (const t of canonical) {
      expect(mintOf(t)).not.toHaveProperty('subject');
      expect(t.inputSchema.properties?.view?.enum, t.name).toContain('brief');
    }
  });
});
