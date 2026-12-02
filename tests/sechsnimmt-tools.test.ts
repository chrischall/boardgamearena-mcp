import { afterEach, describe, expect, it } from 'vitest';
import { parseToolResult } from '@chrischall/mcp-utils/test';
import { USER_ID, harnessFor, ok, payload } from './helpers.js';
import { OPPONENT_ID, TABLE_ID, frameworkGamedatas, tableRecord } from './fixtures.js';
import { sechsnimmtPosition } from '../src/games/sechsnimmt.js';

// Synthetic tables shaped like a live 6 nimmt! capture (2026-12-01): `table` holds the rows
// ({row: [card]}, ordered by location_arg), `hand` the viewer's cards ({id, type_arg = the number}).
// Nothing here reaches Board Game Arena.

const HS = '1000009';
const TABLE_PATH = '/table/table/tableinfos.html';
const GD = '/1/sechsnimmt/sechsnimmt/gamedatas.html';
const GD_AS = (seat: string) => `${GD}?table=${TABLE_ID}&testuser=${seat}`;
const ACT = (a: string) => `/1/sechsnimmt/sechsnimmt/${a}.html`;
const query = (path: string) => new URLSearchParams(path.split('?')[1]);

const STATES = {
  cardSelect: { stateId: 3, stateName: 'cardSelect', type: 'multipleactiveplayer', possibleactions: ['actCardSelect'] },
  takeRow: { stateId: 5, stateName: 'takeRow', type: 'activeplayer', possibleactions: ['actTakeRow'] },
  rowSelect: { stateId: 8, stateName: 'rowSelect', type: 'activeplayer', possibleactions: ['actRowSelect'] },
} as const;

const card = (id: number, n: number, location: string, arg: number | string) => ({
  id: String(id),
  type: 'beef',
  type_arg: String(n),
  location,
  location_arg: String(arg),
});
// Rows: 12 | 23 | 69 | 78 80 81 82 90 (row 4 is full: a card above 90 is its sixth).
const ROWS = {
  '1': [card(16, 12, 'table', 10)],
  '2': [card(25, 23, 'table', 20)],
  '3': [card(62, 69, 'table', 30)],
  '4': [card(77, 82, 'table', 43), card(73, 78, 'table', 40), card(74, 80, 'table', 41), card(75, 81, 'table', 42), card(76, 90, 'table', 44)],
};
const MY_HAND = { '18': card(18, 37, 'hand', USER_ID), '50': card(50, 99, 'hand', USER_ID), '82': card(82, 2, 'hand', USER_ID) };
const HS_HAND = { '7': card(7, 26, 'hand', HS), '9': card(9, 95, 'hand', HS) };

const gdAt = (state: keyof typeof STATES, o: { active?: string; multiactive?: string[]; hand?: object } = {}) => {
  const gd = frameworkGamedatas({ ...STATES[state], possibleactions: [...STATES[state].possibleactions], active: o.active ?? USER_ID });
  return {
    ...gd,
    gamestate: { ...(gd.gamestate as object), ...(o.multiactive ? { multiactive: o.multiactive } : {}) },
    table: ROWS,
    hand: o.hand ?? MY_HAND,
    professional: '1',
  };
};

const hotseatTable = (over: Record<string, unknown> = {}) =>
  tableRecord({
    game_name: 'sechsnimmt',
    game_id: '1008',
    players: {
      [USER_ID]: { fullname: 'PlayerOne', table_order: '1' },
      [HS]: { fullname: '_hotseat01', table_order: '2' },
    },
    ...over,
  });

let h: Awaited<ReturnType<typeof harnessFor>> | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

interface Preview {
  status: string;
  confirmToken: string;
  preview: Record<string, unknown>;
}

const ACTIONS = ['actCardSelect', 'actTakeRow', 'actRowSelect'];

async function play(tool: string, args: Record<string, unknown>, gd: unknown, o: { rec?: unknown; hsGd?: unknown } = {}) {
  h = await harnessFor({
    [TABLE_PATH]: ok(o.rec ?? hotseatTable()),
    [GD]: ok({ data: gd }),
    ...(o.hsGd ? { [GD_AS(HS)]: ok({ data: o.hsGd }) } : {}),
    ...Object.fromEntries(ACTIONS.map((a) => [ACT(a), ok(null)])),
  });
  const res = await h.harness.callTool(tool, { table_id: TABLE_ID, ...args });
  if (res.isError) return { res, first: undefined, sent: [] as Array<{ path: string }> };
  const first = parseToolResult<Preview>(res);
  await h.harness.callTool(tool, { table_id: TABLE_ID, ...args, confirmToken: first.confirmToken });
  const sent = h.transport.apiCalls.filter((c) => ACTIONS.some((a) => c.path.startsWith(`${ACT(a)}?`)));
  return { res, first, sent };
}

describe('sechsnimmtPosition', () => {
  it('reads the rows in order, the hand as numbers with their card ids, and the player count', () => {
    const p = sechsnimmtPosition(gdAt('cardSelect'));
    expect(p.rows).toEqual([[12], [23], [69], [78, 80, 81, 82, 90]]);
    expect(p.hand).toEqual([
      { card: 2, id: '82' },
      { card: 37, id: '18' },
      { card: 99, id: '50' },
    ]);
    expect(p.players).toBe(2);
    expect(p.professional).toBe(false);
  });

  it('a PHP list of rows (0-keyed) and professional > 1 are read too', () => {
    const gd = { ...gdAt('cardSelect'), table: Object.values(ROWS), professional: '2' };
    const p = sechsnimmtPosition(gd);
    expect(p.rows[0]).toEqual([12]);
    expect(p.professional).toBe(true);
  });
});

describe('bga_sechsnimmt_play_card', () => {
  it('sends actCardSelect with the card id of the numbered card', async () => {
    const { first, sent } = await play('bga_sechsnimmt_play_card', { card: 37 }, gdAt('cardSelect', { multiactive: [USER_ID, HS] }));
    expect(first!.preview.move).toMatch(/37/);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.path.split('?')[0]).toBe(ACT('actCardSelect'));
    expect(query(sent[0]!.path).get('card_id')).toBe('18');
    expect(query(sent[0]!.path).has('testuser')).toBe(false);
  });

  it('refuses a card that is not in the hand', async () => {
    const { res } = await play('bga_sechsnimmt_play_card', { card: 50 }, gdAt('cardSelect', { multiactive: [USER_ID] }));
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toMatch(/not in/i);
  });
});

describe('bga_sechsnimmt_take_row', () => {
  it('in takeRow sends actTakeRow {row_id}', async () => {
    const { sent } = await play('bga_sechsnimmt_take_row', { row: 2 }, gdAt('takeRow'));
    expect(sent[0]!.path.split('?')[0]).toBe(ACT('actTakeRow'));
    expect(query(sent[0]!.path).get('row_id')).toBe('2');
  });

  it('in rowSelect (the professional variant) sends actRowSelect {row_id}', async () => {
    const { sent } = await play('bga_sechsnimmt_take_row', { row: 3 }, gdAt('rowSelect'));
    expect(sent[0]!.path.split('?')[0]).toBe(ACT('actRowSelect'));
  });
});

describe('bga_sechsnimmt_play_recommended', () => {
  it('your choice: the advisor\'s card (37 goes safely on row 2; 99 is the sixth on row 4)', async () => {
    const { first, sent } = await play('bga_sechsnimmt_play_recommended', {}, gdAt('cardSelect', { multiactive: [USER_ID, HS] }));
    expect(first!.preview.move).toMatch(/37/);
    expect(query(sent[0]!.path).get('card_id')).toBe('18');
    expect(query(sent[0]!.path).has('testuser')).toBe(false);
  });

  it('the hot seat\'s choice is made from its own hand, read as that seat', async () => {
    const hsGd = gdAt('cardSelect', { multiactive: [HS], hand: HS_HAND });
    const { first, sent } = await play('bga_sechsnimmt_play_recommended', {}, gdAt('cardSelect', { multiactive: [HS] }), { hsGd });
    expect(first!.preview.move).toMatch(/26/);
    const q = query(sent[0]!.path);
    expect([q.get('card_id'), q.get('testuser')]).toEqual(['7', HS]);
  });

  it('takeRow: takes the cheapest row', async () => {
    const { first, sent } = await play('bga_sechsnimmt_play_recommended', {}, gdAt('takeRow'));
    expect(first!.preview.move).toMatch(/row 1/i);
    expect(sent[0]!.path.split('?')[0]).toBe(ACT('actTakeRow'));
    expect(query(sent[0]!.path).get('row_id')).toBe('1');
  });

  it('refuses the professional variant\'s rowSelect (not modelled)', async () => {
    const { res } = await play('bga_sechsnimmt_play_recommended', {}, gdAt('rowSelect'));
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toMatch(/professional/i);
  });

  it('refuses a ranked table outright', async () => {
    const { res } = await play('bga_sechsnimmt_play_recommended', {}, gdAt('takeRow'), {
      rec: hotseatTable({ unranked: '0', options: { '201': '0' } }),
    });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toMatch(/ranked/i);
  });

  it('refuses a real opponent\'s turn', async () => {
    const rec = tableRecord({ game_name: 'sechsnimmt', game_id: '1008' });
    const { res } = await play('bga_sechsnimmt_play_recommended', {}, gdAt('takeRow', { active: OPPONENT_ID }), { rec });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toMatch(/not your turn/i);
  });
});

describe('bga_sechsnimmt_advise', () => {
  it('ranks the hand without reading a table', async () => {
    h = await harnessFor({});
    const res = await h.harness.callTool('bga_sechsnimmt_advise', {
      hand: [99, 37],
      rows: [[12], [23], [69], [78, 80, 81, 82, 90]],
      players: 2,
    });
    const a = parseToolResult<{ best: { card: number }; warning: string }>(res);
    expect(a.best.card).toBe(37);
    expect(a.warning).toMatch(/RANKED/);
    expect(h.transport.apiCalls).toEqual([]);
  });
});

describe('live verification (a whole hot-seat game, 2026-12-01)', () => {
  it('the card and take-row moves carry no caveat; the professional row choice keeps it', async () => {
    const caveat = async (tool: string, args: Record<string, unknown>, gd: unknown) => {
      const { first } = await play(tool, args, gd);
      await h?.harness.close();
      h = undefined;
      return first!.preview.caveat;
    };
    expect(await caveat('bga_sechsnimmt_play_card', { card: 37 }, gdAt('cardSelect', { multiactive: [USER_ID] }))).toBeUndefined();
    expect(await caveat('bga_sechsnimmt_take_row', { row: 2 }, gdAt('takeRow'))).toBeUndefined();
    expect(await caveat('bga_sechsnimmt_play_recommended', {}, gdAt('takeRow'))).toBeUndefined();
    expect(await caveat('bga_sechsnimmt_play_recommended', {}, gdAt('cardSelect', { multiactive: [USER_ID] }))).toBeUndefined();
    expect(await caveat('bga_sechsnimmt_take_row', { row: 2 }, gdAt('rowSelect'))).toBeDefined();
  });

  it('the descriptions say what was verified', async () => {
    h = await harnessFor({});
    const tools = Object.fromEntries((await h.harness.client.listTools()).tools.map((t) => [t.name, t.description ?? '']));
    expect(tools.bga_sechsnimmt_play_card).toMatch(/Live-verified/);
    expect(tools.bga_sechsnimmt_play_card).not.toMatch(/NOT yet live-verified/);
    expect(tools.bga_sechsnimmt_take_row).toMatch(/actTakeRow.*live-verified/is);
    expect(tools.bga_sechsnimmt_take_row).toMatch(/NOT yet live-verified/);
  });
});

describe('bga_wait_for_turn where several act at once (6 nimmt! card select)', () => {
  const wait = async (multiactive: string[], rec: unknown) => {
    h = await harnessFor({ [TABLE_PATH]: ok(rec), [GD]: ok({ data: gdAt('cardSelect', { multiactive }) }) });
    // timeout 1s < poll 2s: one poll, then it times out without a second read.
    return payload(await h.harness.callTool('bga_wait_for_turn', { table_id: TABLE_ID, timeout_seconds: 1, poll_seconds: 2 })) as Record<string, unknown>;
  };
  const remoteTable = () =>
    tableRecord({
      game_name: 'sechsnimmt',
      game_id: '1008',
      players: { [USER_ID]: { fullname: 'PlayerOne', table_order: '1' }, [OPPONENT_ID]: { fullname: 'PlayerTwo', table_order: '2' } },
    });

  it('is not your turn once you have played and only a remote opponent is still to act', async () => {
    const p = await wait([OPPONENT_ID], remoteTable());
    expect(p.your_turn).toBe(false);
    expect(p.turn).toBe('waiting');
  });

  it('is your turn while you are still to act (seat: you)', async () => {
    const p = await wait([USER_ID, OPPONENT_ID], remoteTable());
    expect(p).toMatchObject({ your_turn: true, seat: 'you' });
  });

  it('is a hot-seat seat\'s turn once you have played and it is still to act (seat: hotseat)', async () => {
    const p = await wait([HS], hotseatTable());
    expect(p).toMatchObject({ your_turn: true, seat: 'hotseat' });
  });
});
