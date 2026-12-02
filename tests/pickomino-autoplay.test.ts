import { afterEach, describe, expect, it } from 'vitest';
import { parseToolResult } from '@chrischall/mcp-utils/test';
import ops from '../docs/recon/pickomino-ops.json' with { type: 'json' };
import { USER_ID, harnessFor, ok } from './helpers.js';
import { OPPONENT_ID, TABLE_ID, frameworkGamedatas, tableRecord } from './fixtures.js';

// Positions come from docs/recon/pickomino-ops.json (a live hot-seat game, anonymised):
// seat 1 = 1000009 (the hot seat), seat 2 = 1000001 (= USER_ID). Nothing here reaches BGA.

const HS = '1000009';
const TABLE_PATH = '/table/table/tableinfos.html';
const GAMEDATAS = '/1/pickomino/pickomino/gamedatas.html';
const ACT = (a: string) => `/1/pickomino/pickomino/${a}.html`;
const query = (path: string) => new URLSearchParams(path.split('?')[1]);

type Op = { op_id: string; op_op: string; op_args: string; op_player: string };
const upTo = (last: number, extra: Array<[string, string]> = []) => {
  const base = Object.fromEntries(Object.entries(ops as Record<string, Op>).filter(([id]) => Number(id) <= last));
  extra.forEach(([op_op, op_args], i) => {
    const id = String(last + 1 + i);
    base[id] = { op_id: id, op_op, op_args, op_player: '0' };
  });
  return base;
};

const STATES = {
  playerTurn: { stateId: 2, stateName: 'playerTurn', possibleactions: ['RollDice'] },
  getdietile: { stateId: 3, stateName: 'getdietile', possibleactions: ['getadie', 'getatile', 'failedAttempt'] },
  diceortile: { stateId: 5, stateName: 'diceortile', possibleactions: ['RollDice', 'getatile', 'failedAttempt'] },
} as const;

const gdAt = (state: keyof typeof STATES, active: string, op: Record<string, Op>) => ({
  ...frameworkGamedatas({ ...STATES[state], possibleactions: [...STATES[state].possibleactions], active }),
  op,
});

const record = (over: Record<string, unknown> = {}) =>
  tableRecord({
    game_name: 'pickomino',
    game_id: '2437',
    players: {
      [USER_ID]: { fullname: 'PlayerOne', table_order: '2' },
      [HS]: { fullname: '_hotseat01', table_order: '1' },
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

async function play(gd: unknown, rec = record()) {
  h = await harnessFor({
    [TABLE_PATH]: ok(rec),
    [GAMEDATAS]: ok({ data: gd }),
    [ACT('RollDice')]: ok(null),
    [ACT('getadie')]: ok(null),
    [ACT('getatile')]: ok(null),
    [ACT('failedAttempt')]: ok(null),
  });
  const res = await h.harness.callTool('bga_pickomino_play_recommended', { table_id: TABLE_ID });
  if (res.isError) return { res, first: undefined, sent: [] as Array<{ path: string }> };
  const first = parseToolResult<Preview>(res);
  await h.harness.callTool('bga_pickomino_play_recommended', { table_id: TABLE_ID, confirmToken: first.confirmToken });
  const sent = h.transport.apiCalls.filter((c) => /\/(RollDice|getadie|getatile|failedAttempt)\.html/.test(c.path));
  return { res, first, sent };
}

describe('bga_pickomino_play_recommended', () => {
  it('a pending roll: keeps the advisor\'s face (two worms) for the hot seat, with lastop and testuser', async () => {
    const { first, sent } = await play(gdAt('getdietile', HS, upTo(6)));
    expect(first!.preview.move).toMatch(/worm/i);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.path.split('?')[0]).toBe(ACT('getadie'));
    const q = query(sent[0]!.path);
    expect(q.get('die')).toBe('6');
    expect(q.get('lastop')).toBe('6');
    expect(q.get('testuser')).toBe(HS);
  });

  it('after a keep, rolls on when the advisor says so', async () => {
    const { sent } = await play(gdAt('diceortile', HS, upTo(7)));
    expect(sent[0]!.path.split('?')[0]).toBe(ACT('RollDice'));
    expect(query(sent[0]!.path).get('lastop')).toBe('7');
  });

  it('stops and takes the grill tile matching the kept sum (29: from=29, pid=0)', async () => {
    const { first, sent } = await play(gdAt('diceortile', HS, upTo(13)));
    expect(first!.preview.move).toMatch(/29/);
    expect(sent[0]!.path.split('?')[0]).toBe(ACT('getatile'));
    const q = query(sent[0]!.path);
    expect([q.get('from'), q.get('pid'), q.get('lastop')]).toEqual(['29', '0', '13']);
  });

  it('your own turn start: rolls, with no testuser', async () => {
    const { sent } = await play(gdAt('playerTurn', USER_ID, upTo(18)));
    expect(sent[0]!.path.split('?')[0]).toBe(ACT('RollDice'));
    expect(query(sent[0]!.path).has('testuser')).toBe(false);
  });

  it('steals the opponent\'s top tile when the kept sum matches it (from = their position after the player)', async () => {
    // After op 52 seat 2 (USER_ID) holds 28; seat 1 then keeps 6,6,5,5,4,4 = 28.
    const op = upTo(52, [
      ['START', '0,1'],
      ['PRESI', '0,0,6,6,10,6'],
      ['PRESI', '0,2,5,5,20,5'],
      ['PRESI', '0,4,4,4,28,4'],
    ]);
    const { first, sent } = await play(gdAt('diceortile', HS, op));
    expect(first!.preview.move).toMatch(/steal|from/i);
    expect(first!.preview).not.toHaveProperty('caveat');
    const q = query(sent[0]!.path);
    expect([q.get('from'), q.get('pid')]).toEqual(['1', USER_ID]);
  });

  it('refuses a ranked table outright', async () => {
    const { res } = await play(gdAt('getdietile', HS, upTo(6)), record({ unranked: '0', options: { '201': '0' } }));
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toMatch(/ranked/i);
  });

  it('refuses a real opponent\'s turn', async () => {
    const rec = tableRecord({ game_name: 'pickomino', game_id: '2437' });
    const { res } = await play(gdAt('getdietile', OPPONENT_ID, upTo(6)), rec);
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toMatch(/not your turn/i);
  });
});
