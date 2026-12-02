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
      'bga_cantstop_advise',
      'bga_cantstop_choose_dice',
      'bga_cantstop_confirm_bust',
      'bga_cantstop_continue',
      'bga_get_game_state',
      'bga_get_history',
      'bga_get_table',
      'bga_healthcheck',
      'bga_list_tables',
    ]);
  });

  it('sets an explicit boolean readOnlyHint on every tool', () => {
    expect(Object.entries(ann).filter(([, a]) => typeof a?.readOnlyHint !== 'boolean').map(([n]) => n)).toEqual([]);
  });

  it('never lets a read claim to be destructive', () => {
    expect(Object.entries(ann).filter(([, a]) => a?.readOnlyHint === true && a?.destructiveHint === true).map(([n]) => n)).toEqual([]);
  });

  it('marks every tool open-world (all reach BGA through the browser bridge)', () => {
    expect(Object.entries(ann).filter(([, a]) => a?.openWorldHint !== true).map(([n]) => n)).toEqual([]);
  });

  it('the core reads are read-only and idempotent', () => {
    for (const n of ['bga_list_tables', 'bga_get_table', 'bga_get_game_state', 'bga_get_history', 'bga_cantstop_advise']) {
      expect(ann[n]?.readOnlyHint, n).toBe(true);
      expect(ann[n]?.idempotentHint, n).toBe(true);
    }
  });

  it('every move is a non-read, destructive (a move cannot be taken back), non-idempotent write — and nothing else is', () => {
    const MOVES = ['bga_cantstop_choose_dice', 'bga_cantstop_confirm_bust', 'bga_cantstop_continue'];
    expect(Object.entries(ann).filter(([, a]) => a?.readOnlyHint === false).map(([n]) => n).sort()).toEqual(MOVES);
    for (const n of MOVES) {
      expect(ann[n]?.destructiveHint, n).toBe(true);
      expect(ann[n]?.idempotentHint, n).toBe(false);
    }
  });
});
