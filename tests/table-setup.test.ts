import { afterEach, describe, expect, it } from 'vitest';
import { parseToolResult } from '@chrischall/mcp-utils/test';
import { SIGNED_IN_PAGE, USER_ID, harnessFor, ok } from './helpers.js';
import { TABLE_ID, tableRecord } from './fixtures.js';
import { parseGameList, restrictionsOf } from '../src/tools/table-setup.js';
import { OPPONENT_ID } from './fixtures.js';

// Synthetic games, tables and players only. No call here reaches Board Game Arena.

const GAMES = [
  { id: 11, name: 'cantstop', display_name_en: "Can't Stop", premium: false, media: { icon: { default: '1' } } },
  { id: 1873, name: 'heat', display_name_en: 'Heat: Pedal to the Metal', premium: true },
];
const PAGE = SIGNED_IN_PAGE.replace('</script>', `var globalUserInfos = {"x":1,"game_list":${JSON.stringify(GAMES)},"y":[]};</script>`);
const NEW_TABLE = '900000777';

const P = {
  list: '/tablemanager/tablemanager/tableinfos.html',
  one: '/table/table/tableinfos.html',
  create: '/table/table/createnew.html',
  option: '/table/table/changeoption.html',
  invite: '/table/table/invitePlayer.html',
  open: '/table/table/openTableNow.html',
  join: '/table/table/joingame.html',
  start: '/table/table/startgame.html',
  accept: '/table/table/acceptGameStart.html',
  quit: '/table/table/quitgame.html',
};
const WRITES = [P.create, P.option, P.invite, P.open, P.join, P.start, P.accept, P.quit];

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

function routes(over: Record<string, unknown> = {}) {
  const r: Record<string, unknown> = {
    '/gameinprogress': PAGE,
    [P.one]: ok(tableRecord({ status: 'open' })),
    [P.create]: ok({ table: Number(NEW_TABLE) }),
  };
  for (const w of WRITES) if (!(w in r)) r[w] = ok(null);
  return { ...r, ...over };
}

const writes = (t: { apiCalls: Array<{ path: string }> }) =>
  t.apiCalls
    .filter((c) => WRITES.includes(c.path.split('?')[0]!))
    .map((c) => {
      const [path, qs] = c.path.split('?');
      return { path, q: Object.fromEntries(new URLSearchParams(qs)) };
    });

async function confirmed(tool: string, args: Record<string, unknown>) {
  const first = parseToolResult<Preview>(await h!.harness.callTool(tool, args));
  expect(first.status).toBe('confirmation-required');
  expect(writes(h!.transport)).toEqual([]);
  const res = await h!.harness.callTool(tool, { ...args, confirmToken: first.confirmToken });
  return { first, res, body: parseToolResult<Record<string, unknown>>(res) };
}

describe('the game catalogue', () => {
  it('reads every page\'s embedded game_list', () => {
    expect(parseGameList(PAGE)).toEqual([
      { id: '11', name: 'cantstop', display_name: "Can't Stop", premium: false },
      { id: '1873', name: 'heat', display_name: 'Heat: Pedal to the Metal', premium: true },
    ]);
    expect(parseGameList('<html>nothing</html>')).toEqual([]);
  });

  it('an unknown game name is an error that suggests near names', async () => {
    h = await harnessFor(routes());
    const res = await h.harness.callTool('bga_find_tables', { game: 'hea' });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toContain('heat (Heat: Pedal to the Metal)');
  });
});

describe('table restrictions', () => {
  it('reads the level, reputation and group filters as the lobby sends them (shapes seen live)', () => {
    expect(
      restrictionsOf({
        level_filter: { log: '${up} and above', args: { i18n: ['up'], up: 'Strong players' } },
        reputation_filter: '<div class="iblock">\u262f &ge; 85%</div>',
        filter_group_name: 'Club',
      }),
    ).toEqual({ restrictions: ['level: Strong players and above', 'reputation: ☯ ≥ 85%', 'group only: Club'] });
    expect(restrictionsOf({ level_filter: { log: '', args: [] }, reputation_filter: '' })).toEqual({});
  });
});

describe('bga_find_tables', () => {
  it('lists the open tables of a game by its name', async () => {
    h = await harnessFor(
      routes({
        [P.list]: ok({
          tables: {
            [String(TABLE_ID)]: tableRecord({ status: 'open', options: { '200': '9', '201': '1' } }),
            '900000002': tableRecord({ id: '900000002', status: 'tournamentopen', players: [] }),
          },
          tableorder: [],
        }),
      }),
    );
    const body = parseToolResult<{ game_id: string; count: number; tables: Array<Record<string, unknown>> }>(
      await h.harness.callTool('bga_find_tables', { game: 'cantstop' }),
    );
    expect(body.game_id).toBe('11');
    expect(body.count).toBe(1);
    expect(body.tables[0]).toMatchObject({ id: String(TABLE_ID), status: 'open', ranked: false, speed: 'realtime, no time limit (friends only)' });
    expect((body as Record<string, unknown>).tournament_tables_left_out).toBe(1);
    const q = new URLSearchParams(h.transport.apiCalls.find((c) => c.path.startsWith(P.list))!.path.split('?')[1]);
    expect(Object.fromEntries(q)).toEqual({ status: 'open', games: '11' });
  });
});

describe('bga_create_table', () => {
  it('previews first, then creates a FRIENDLY table, adds hot-seat players and leaves a hot-seat table unopened', async () => {
    h = await harnessFor(routes());
    const { first, body } = await confirmed('bga_create_table', { game: 'cantstop', hotseat_players: ['Bob'] });
    expect(first.preview).toMatchObject({ game_id: '11', ranked: false, hotseat_players: ['Bob'], opened_to_others: false });
    // Create was verified live (2026-12-02): no caveat.
    expect(first.preview.caveat).toBeUndefined();
    expect(writes(h.transport)).toEqual([
      { path: P.create, q: { game: '11', gamemode: 'realtime', forceManual: 'true', is_meeting: 'false' } },
      // Speed before game mode: option 200 makes it realtime, and changing it resets 201 (live 2026-12-02).
      { path: P.option, q: { table: NEW_TABLE, id: '200', value: '1' } },
      { path: P.option, q: { table: NEW_TABLE, id: '201', value: '1' } },
      { path: P.invite, q: { table: NEW_TABLE, player: '-1', hotseat: 'Bob' } },
    ]);
    expect(body).toMatchObject({ status: 'created', table_id: NEW_TABLE });
  });

  it('opens a table without hot-seat players to others; ranked true sets Normal mode', async () => {
    h = await harnessFor(routes());
    const { first } = await confirmed('bga_create_table', { game: '11', mode: 'async', ranked: true });
    expect(first.preview).toMatchObject({ ranked: true, opened_to_others: true });
    expect(String(first.preview.ranked_note)).toMatch(/RANKED/);
    expect(writes(h.transport).map((w) => [w.path, w.q.value ?? w.q.gamemode ?? ''])).toEqual([
      [P.create, 'async'],
      [P.option, '15'],
      [P.option, '0'],
      [P.open, ''],
    ]);
  });

  it('says when the filled hot-seat table has already started, and its speed', async () => {
    h = await harnessFor(routes({ [P.one]: ok(tableRecord({ id: NEW_TABLE, status: 'asyncplay', options: { '200': '15', '201': '1' } })) }));
    const { body } = await confirmed('bga_create_table', { game: 'cantstop', mode: 'async', hotseat_players: ['Bob'] });
    expect(body.speed).toBe('turn-based (option 200 = 15)');
    expect(String(body.next)).toMatch(/already started/);
  });

  it('a later step that fails reports the table it made, so it can be fixed or left', async () => {
    h = await harnessFor(routes({ [P.invite]: { status: '0', error: 'Not allowed' } }));
    const { body } = await confirmed('bga_create_table', { game: 'cantstop', hotseat_players: ['Bob'] });
    expect(body).toMatchObject({ status: 'partial', table_id: NEW_TABLE, failed: 'add hot-seat player Bob' });
    expect(String(body.next)).toContain('bga_leave_table');
  });

  it('an answer with no table id is unknown, not a failure', async () => {
    h = await harnessFor(routes({ [P.create]: ok({}) }));
    const { body } = await confirmed('bga_create_table', { game: 'cantstop' });
    expect(body.status).toBe('unknown');
    expect(writes(h.transport).map((w) => w.path)).toEqual([P.create]);
  });

  it('a creation BGA never answered is unknown and nothing more is sent', async () => {
    h = await harnessFor(routes({ [P.create]: { status: 502, body: 'Bad gateway' } }));
    const { body } = await confirmed('bga_create_table', { game: 'cantstop' });
    expect(body.status).toBe('unknown');
    expect(writes(h.transport).map((w) => w.path)).toEqual([P.create]);
  });
});

describe('join, start, accept, leave', () => {
  it.each([
    ['bga_join_table', P.join, {}],
    ['bga_start_table', P.start, { autostart: 'true' }],
    ['bga_accept_game_start', P.accept, {}],
    ['bga_leave_table', P.quit, { neutralized: 'true' }],
  ])('%s previews the table, then sends its one request', async (tool, path, extra) => {
    // The table as BGA shows it: the user seated until a leave is sent.
    let left = false;
    const rec = () =>
      ok(tableRecord(left ? { players: { [OPPONENT_ID]: { fullname: 'PlayerTwo', table_order: '2' } } } : {}));
    h = await harnessFor(
      routes({
        [P.one]: rec,
        [P.quit]: () => {
          left = true;
          return ok('ok');
        },
      }),
    );
    const { first, body } = await confirmed(tool, { table_id: TABLE_ID });
    expect(first.preview.table).toMatchObject({ id: String(TABLE_ID), game: 'cantstop', ranked: false });
    expect(writes(h.transport)).toEqual([{ path, q: { table: String(TABLE_ID), ...extra } }]);
    expect(body.status).toBe('sent');
  });

  it('a leave BGA answers "ok" while the table still seats you is reported unconfirmed', async () => {
    h = await harnessFor(routes());
    const { body } = await confirmed('bga_leave_table', { table_id: TABLE_ID });
    expect(body).toMatchObject({ status: 'unconfirmed', seated: true });
  });

  it('leaving a table you do not sit at says there is nothing to leave', async () => {
    h = await harnessFor(routes({ [P.one]: ok(tableRecord({ players: { [OPPONENT_ID]: { fullname: 'PlayerTwo' } } })) }));
    const first = parseToolResult<Preview>(await h.harness.callTool('bga_leave_table', { table_id: TABLE_ID }));
    expect(first.preview.warning).toMatch(/not seated/);
  });

  it('only accept, not yet seen to succeed live, carries the caveat', async () => {
    h = await harnessFor(routes());
    const caveat = async (tool: string) =>
      parseToolResult<Preview>(await h!.harness.callTool(tool, { table_id: TABLE_ID })).preview.caveat;
    expect(await caveat('bga_join_table')).toBeUndefined();
    expect(await caveat('bga_accept_game_start')).toMatch(/not yet been seen to succeed live/);
    expect(await caveat('bga_start_table')).toBeUndefined();
    expect(await caveat('bga_leave_table')).toBeUndefined();
  });

  it('leaving a game in play warns that it is abandoning', async () => {
    h = await harnessFor(routes({ [P.one]: ok(tableRecord({ status: 'play' })) }));
    const first = parseToolResult<Preview>(await h.harness.callTool('bga_leave_table', { table_id: TABLE_ID }));
    expect(String(first.preview.warning)).toMatch(/abandons/);
  });

  it('joining a table you already sit at says so', async () => {
    h = await harnessFor(routes());
    const first = parseToolResult<Preview>(await h.harness.callTool('bga_join_table', { table_id: TABLE_ID }));
    expect(first.preview.warning).toBe('You are already seated at this table.');
    expect(USER_ID in (tableRecord().players as Record<string, unknown>)).toBe(true);
  });

  it('a token for one table does not send at another', async () => {
    h = await harnessFor(routes());
    const first = parseToolResult<Preview>(await h.harness.callTool('bga_start_table', { table_id: TABLE_ID }));
    await h.harness.callTool('bga_start_table', { table_id: TABLE_ID + 1, confirmToken: first.confirmToken });
    expect(writes(h.transport)).toEqual([]);
  });
});
