import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { harnessFor } from './helpers.js';

/**
 * Fleet annotation meta-test, read off the wire (tools/list). A move tool
 * must be added to MOVES on purpose (and gated by confirmWrite).
 */
interface Ann {
  readOnlyHint?: unknown;
  destructiveHint?: unknown;
  idempotentHint?: unknown;
  openWorldHint?: unknown;
}

let h: Awaited<ReturnType<typeof harnessFor>>;
let ann: Record<string, Ann | undefined>;

beforeAll(async () => {
  h = await harnessFor();
  ann = Object.fromEntries(
    (await h.harness.client.listTools()).tools.map((t) => [t.name, t.annotations as Ann | undefined]),
  );
});
afterAll(async () => {
  await h?.harness.close();
});

describe('tool annotations', () => {
  it('covers the full surface (guards against a registrar being dropped)', () => {
    expect(Object.keys(ann).sort()).toEqual([
      'bga_accept_game_start',
      'bga_cantstop_advise',
      'bga_cantstop_choose_dice',
      'bga_cantstop_confirm_bust',
      'bga_cantstop_continue',
      'bga_cantstop_play_recommended',
      'bga_create_table',
      'bga_downforce_bid',
      'bga_downforce_choose',
      'bga_downforce_decline_move',
      'bga_downforce_move_car',
      'bga_downforce_play_speed_card',
      'bga_find_tables',
      'bga_game_actions',
      'bga_game_data',
      'bga_game_rules',
      'bga_get_game_state',
      'bga_get_history',
      'bga_get_table',
      'bga_healthcheck',
      'bga_join_table',
      'bga_leave_table',
      'bga_list_tables',
      'bga_perform_action',
      'bga_pickomino_advise',
      'bga_pickomino_play_recommended',
      'bga_pickomino_roll',
      'bga_pickomino_take_die',
      'bga_pickomino_take_tile',
      'bga_play_recommended',
      'bga_search_game_code',
      'bga_sechsnimmt_advise',
      'bga_sechsnimmt_play_card',
      'bga_sechsnimmt_play_recommended',
      'bga_sechsnimmt_take_row',
      'bga_start_table',
      'bga_wait_for_turn',
      'bga_whoami',
    ]);
  });

  it('sets an explicit boolean readOnlyHint on every tool', () => {
    expect(Object.entries(ann).filter(([, a]) => typeof a?.readOnlyHint !== 'boolean').map(([n]) => n)).toEqual([]);
  });

  it('never lets a read claim to be destructive', () => {
    expect(Object.entries(ann).filter(([, a]) => a?.readOnlyHint === true && a?.destructiveHint === true).map(([n]) => n)).toEqual([]);
  });

  it('marks every tool that reaches BGA open-world; the pure Pickomino and 6 nimmt! maths is closed-world', () => {
    const PURE = ['bga_pickomino_advise', 'bga_sechsnimmt_advise'];
    expect(Object.entries(ann).filter(([, a]) => a?.openWorldHint !== true).map(([n]) => n)).toEqual(PURE);
    for (const n of PURE) expect(ann[n]?.openWorldHint, n).toBe(false);
  });

  it('the core reads are read-only and idempotent', () => {
    for (const n of [
      'bga_list_tables',
      'bga_get_table',
      'bga_get_game_state',
      'bga_get_history',
      'bga_game_actions',
      'bga_game_data',
      'bga_search_game_code',
      'bga_game_rules',
      'bga_cantstop_advise',
      'bga_pickomino_advise',
      'bga_sechsnimmt_advise',
    ]) {
      expect(ann[n]?.readOnlyHint, n).toBe(true);
      expect(ann[n]?.idempotentHint, n).toBe(true);
    }
  });

  it('every move is a non-read, destructive (a move cannot be taken back), non-idempotent write — and nothing else is', () => {
    const MOVES = [
      'bga_cantstop_choose_dice',
      'bga_cantstop_confirm_bust',
      'bga_cantstop_continue',
      'bga_cantstop_play_recommended',
      'bga_downforce_bid',
      'bga_downforce_choose',
      'bga_downforce_decline_move',
      'bga_downforce_move_car',
      'bga_downforce_play_speed_card',
      'bga_perform_action',
      'bga_pickomino_play_recommended',
      'bga_pickomino_roll',
      'bga_pickomino_take_die',
      'bga_pickomino_take_tile',
      'bga_play_recommended',
      'bga_sechsnimmt_play_card',
      'bga_sechsnimmt_play_recommended',
      'bga_sechsnimmt_take_row',
    ];
    // Table set-up writes (src/tools/table-setup.ts): creating or joining a table can be undone by leaving it;
    // starting, accepting a start and leaving cannot.
    const TABLE_WRITES = { bga_create_table: false, bga_join_table: false, bga_start_table: true, bga_accept_game_start: true, bga_leave_table: true };
    expect(Object.entries(ann).filter(([, a]) => a?.readOnlyHint === false).map(([n]) => n).sort()).toEqual(
      [...MOVES, ...Object.keys(TABLE_WRITES)].sort(),
    );
    for (const [n, destructive] of Object.entries(TABLE_WRITES)) {
      expect(ann[n]?.destructiveHint, n).toBe(destructive);
      expect(ann[n]?.idempotentHint, n).toBe(false);
    }
    for (const n of MOVES) {
      expect(ann[n]?.destructiveHint, n).toBe(true);
      expect(ann[n]?.idempotentHint, n).toBe(false);
    }
  });
});
