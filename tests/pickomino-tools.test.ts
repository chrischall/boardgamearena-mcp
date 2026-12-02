import { afterEach, describe, expect, it } from 'vitest';
import { parseToolResult } from '@chrischall/mcp-utils/test';
import { TOKEN, harnessFor, ok, payload } from './helpers.js';
import { OPPONENT_ID, TABLE_ID, frameworkGamedatas, tableRecord } from './fixtures.js';

// Synthetic tables and players only. No call here reaches Board Game Arena.

const TABLE_PATH = '/table/table/tableinfos.html';
const GAMEDATAS = '/1/pickomino/pickomino/gamedatas.html';
const ACT = (a: string) => `/1/pickomino/pickomino/${a}.html`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ALL_TILES = Array.from({ length: 16 }, (_, i) => 21 + i);

let h: Awaited<ReturnType<typeof harnessFor>> | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const pickRecord = (over: Record<string, unknown> = {}) =>
  tableRecord({ game_name: 'pickomino', game_id: '2437', ...over });

function routes(gd: unknown = frameworkGamedatas(), rec = pickRecord(), extra: Record<string, unknown> = {}) {
  return { [TABLE_PATH]: ok(rec), [GAMEDATAS]: ok({ data: gd }), ...extra };
}

async function setup(r: Record<string, unknown>) {
  h = await harnessFor(r);
  return h;
}

interface Preview {
  status: string;
  confirmToken: string;
  preview: Record<string, unknown>;
}

const moves = (t: { apiCalls: Array<{ path: string }> }) =>
  t.apiCalls.filter((c) => /\/(RollDice|getadie|getatile)\.html/.test(c.path));

describe('bga_pickomino_advise (pure maths)', () => {
  it('ranks the keeps of a roll and makes no request', async () => {
    const t = await setup({});
    const res = await t.harness.callTool('bga_pickomino_advise', {
      roll: [6, 6, 5, 4, 3, 2, 1, 1],
      grill: ALL_TILES,
    });
    expect(res.isError).toBeFalsy();
    const p = payload(res);
    expect((p.best as { face: number }).face).toBe(6);
    expect(String(p.recommendation)).toMatch(/worm/);
    expect(String(p.warning)).toMatch(/RANKED/);
    expect(t.transport.calls).toEqual([]);
  });

  it('answers stop-or-roll when no roll is given', async () => {
    const t = await setup({});
    const p = payload(
      await t.harness.callTool('bga_pickomino_advise', { kept: [6, 6, 6, 5, 5, 5, 4], grill: [21] }),
    );
    expect(p.then).toBe('stop');
    expect(p.bust_chance_next_roll).toBe(0.5);
  });

  it('turns bad input into a tool error', async () => {
    const t = await setup({});
    const res = await t.harness.callTool('bga_pickomino_advise', { roll: [1, 2], kept: [6], grill: ALL_TILES });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toMatch(/8/);
  });
});

describe('bga_pickomino_roll', () => {
  const args = { table_id: TABLE_ID, lastop: 42 };

  it('phase 1 previews (ranked flag, no caveat: RollDice is live-verified) and sends nothing', async () => {
    const t = await setup(routes());
    const first = parseToolResult<Preview>(await t.harness.callTool('bga_pickomino_roll', args));
    expect(first.status).toBe('confirmation-required');
    const shown = JSON.stringify(first.preview);
    expect(shown).toContain('"ranked":false');
    expect(shown).toContain('Pickomino');
    expect(first.preview).not.toHaveProperty('caveat');
    expect(moves(t.transport)).toEqual([]);
  });

  it('phase 2 sends RollDice with lastop, a fresh lock, the table and noerrortracking', async () => {
    const t = await setup(routes(undefined, undefined, { [ACT('RollDice')]: ok(null) }));
    const first = parseToolResult<Preview>(await t.harness.callTool('bga_pickomino_roll', args));
    const res = await t.harness.callTool('bga_pickomino_roll', { ...args, confirmToken: first.confirmToken });
    expect(res.isError).toBeFalsy();
    const sent = moves(t.transport);
    expect(sent).toHaveLength(1);
    const [path, qs] = sent[0]!.path.split('?');
    expect(path).toBe(ACT('RollDice'));
    const q = new URLSearchParams(qs);
    expect([...q.keys()]).toEqual(['lastop', 'lock', 'table', 'noerrortracking']);
    expect(q.get('lastop')).toBe('42');
    expect(q.get('lock')).toMatch(UUID);
    expect((sent[0] as { headers?: Record<string, string> }).headers?.['X-Request-Token']).toBe(TOKEN);
  });

  it('without lastop, sends the highest op_id in gamedatas.op (live-verified 2026-12-01)', async () => {
    const gd = {
      ...frameworkGamedatas(),
      op: {
        '2': { op_id: '2', op_op: 'WHOAMI', op_args: '0,2,1', op_player: '0' },
        '12': { op_id: '12', op_op: 'DADI', op_args: '0,6,3,3', op_player: '0' },
        '9': { op_id: '9', op_op: 'PRESI', op_args: '0,2,5,15,5', op_player: '0' },
      },
    };
    const t = await setup(routes(gd, undefined, { [ACT('RollDice')]: ok(null) }));
    const first = parseToolResult<Preview>(await t.harness.callTool('bga_pickomino_roll', { table_id: TABLE_ID }));
    expect(first.preview.lastop).toBe(12);
    await t.harness.callTool('bga_pickomino_roll', { table_id: TABLE_ID, confirmToken: first.confirmToken });
    expect(new URLSearchParams(moves(t.transport)[0]!.path.split('?')[1]).get('lastop')).toBe('12');
  });

  it('without lastop and with no op log, asks for it', async () => {
    const t = await setup(routes());
    const res = await t.harness.callTool('bga_pickomino_roll', { table_id: TABLE_ID });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toMatch(/lastop/);
  });

  it('refuses another game\'s table, and a table where it is someone else\'s turn', async () => {
    const t1 = await setup(routes(undefined, tableRecord()));
    const wrong = await t1.harness.callTool('bga_pickomino_roll', args);
    expect(wrong.isError).toBe(true);
    expect(JSON.stringify(wrong)).toMatch(/not Pickomino/);
    await t1.harness.close();
    h = undefined;
    const t2 = await setup(routes(frameworkGamedatas({ active: OPPONENT_ID })));
    const notMine = await t2.harness.callTool('bga_pickomino_roll', args);
    expect(notMine.isError).toBe(true);
    expect(JSON.stringify(notMine)).toMatch(/not your turn/i);
  });
});

describe('bga_pickomino_take_die', () => {
  it('sends getadie {die, lastop}', async () => {
    const t = await setup(routes(undefined, undefined, { [ACT('getadie')]: ok(null) }));
    const args = { table_id: TABLE_ID, die: 6, lastop: '43' };
    const first = parseToolResult<Preview>(await t.harness.callTool('bga_pickomino_take_die', args));
    expect(JSON.stringify(first.preview)).toMatch(/worm/);
    await t.harness.callTool('bga_pickomino_take_die', { ...args, confirmToken: first.confirmToken });
    const q = new URLSearchParams(moves(t.transport)[0]!.path.split('?')[1]);
    expect([...q.keys()]).toEqual(['die', 'lastop', 'lock', 'table', 'noerrortracking']);
    expect(q.get('die')).toBe('6');
    expect(q.get('lastop')).toBe('43');
  });
});

describe('bga_pickomino_take_tile', () => {
  it('sends getatile {from, pid, lastop}', async () => {
    const t = await setup(routes(undefined, undefined, { [ACT('getatile')]: ok(null) }));
    const args = { table_id: TABLE_ID, from: 'grill', pid: '0', lastop: 44 };
    const first = parseToolResult<Preview>(await t.harness.callTool('bga_pickomino_take_tile', args));
    expect(first.status).toBe('confirmation-required');
    await t.harness.callTool('bga_pickomino_take_tile', { ...args, confirmToken: first.confirmToken });
    const q = new URLSearchParams(moves(t.transport)[0]!.path.split('?')[1]);
    expect([...q.keys()]).toEqual(['from', 'pid', 'lastop', 'lock', 'table', 'noerrortracking']);
    expect(q.get('from')).toBe('grill');
    expect(q.get('pid')).toBe('0');
  });
});

describe('descriptions', () => {
  it('every Pickomino tool warns about ranked play; every move says it is live-verified and mentions lastop', async () => {
    const t = await setup({});
    const tools = (await t.harness.client.listTools()).tools.filter((x) => x.name.startsWith('bga_pickomino_'));
    expect(tools.map((x) => x.name).sort()).toEqual([
      'bga_pickomino_advise',
      'bga_pickomino_play_recommended',
      'bga_pickomino_roll',
      'bga_pickomino_take_die',
      'bga_pickomino_take_tile',
    ]);
    for (const tool of tools) {
      expect(tool.description, tool.name).toMatch(/RANKED/);
      expect(tool.description, tool.name).toMatch(/unranked/);
      if (tool.name !== 'bga_pickomino_advise' && tool.name !== 'bga_pickomino_play_recommended') {
        expect(tool.description, tool.name).toMatch(/Live-verified/);
        expect(tool.description, tool.name).toMatch(/lastop/);
      }
    }
  });
});
