import { afterEach, describe, expect, it } from 'vitest';
import { isRanked, projectMove, renderLog, stateName } from '../src/tables.js';
import { USER_ID, harnessFor, ok, payload } from './helpers.js';
import { OPPONENT_ID, TABLE_ID, cantstopGamedatas, cantstopHistory, tableRecord } from './fixtures.js';

const LIST_PATH = '/tablemanager/tablemanager/tableinfos.html';
const TABLE_PATH = '/table/table/tableinfos.html';
const GAMEDATAS = '/1/cantstop/cantstop/gamedatas.html';
const HISTORY = '/1/cantstop/cantstop/notificationHistory.html';

let h: Awaited<ReturnType<typeof harnessFor>> | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

async function call(routes: Record<string, unknown>, name: string, args: Record<string, unknown> = {}) {
  h = await harnessFor(routes);
  const result = (await h.harness.client.callTool({ name, arguments: args })) as { isError?: boolean };
  return { result, transport: h.transport, text: JSON.stringify(result) };
}

/** The untrusted envelope's payload (`data` when nested, else the envelope itself). */
function body(result: unknown): Record<string, unknown> {
  const p = payload(result);
  expect(p.untrusted_content).toBe(true);
  return p;
}

describe('isRanked', () => {
  // Live 2026-12-01: ranked tables had unranked "0" and options 201 "0"; a
  // training-mode hot-seat table had unranked "0" too, but options 201 "1".
  it('options 201 = "1" (training mode) is unranked, whatever the unranked field says', () => {
    expect(isRanked({ unranked: '0', options: { '201': '1' } })).toBe(false);
    expect(isRanked({ options: { '201': 1 } })).toBe(false);
  });

  it('reads the single-table shape too: 201 is {name: "Game mode", value} (0 Normal, 1 Friendly, 2 Arena)', () => {
    expect(isRanked({ unranked: '0', options: { '201': { name: 'Game mode', value: '1' } } })).toBe(false);
    expect(isRanked({ unranked: '0', options: { '201': { name: 'Game mode', value: '0' } } })).toBe(true);
    expect(isRanked({ unranked: '0', options: { '201': { name: 'Game mode', value: '2' } } })).toBe(true);
  });

  it('options 201 = "0" with unranked "0" is ranked', () => {
    expect(isRanked({ unranked: '0', options: { '201': '0' } })).toBe(true);
  });

  it('falls back to the unranked field, and unknown stays unknown', () => {
    expect(isRanked({ unranked: '0' })).toBe(true);
    expect(isRanked({ unranked: '1' })).toBe(false);
    expect(isRanked({})).toBeUndefined();
  });
});

describe('stateName', () => {
  it('maps gamestate.id through gamestates (gamestate.name is null on the wire)', () => {
    expect(stateName(cantstopGamedatas)).toBe('continueChoice');
    expect(stateName({ gamestate: { id: 5 }, gamestates: { '5': { name: 'diceChoice' } } })).toBe('diceChoice');
  });

  it('falls back to gamestate.name, then undefined', () => {
    expect(stateName({ gamestate: { id: 77, name: 'odd' }, gamestates: {} })).toBe('odd');
    expect(stateName({})).toBeUndefined();
  });
});

describe('renderLog', () => {
  it('fills ${…} from args, nested i18n objects included, and strips HTML', () => {
    const args = {
      players: '<b><span style="color:#008000">PlayerOne</span></b>',
      change_preferences: { log: '<a href="x">${label}</a>', args: { label: 'Change my preferences.' } },
    };
    expect(renderLog('Color of ${players} has been chosen. ${change_preferences}', args)).toBe(
      'Color of PlayerOne has been chosen. Change my preferences.',
    );
  });

  it('leaves an unknown placeholder visible and returns "" for no log', () => {
    expect(renderLog('${who} rolls', {})).toBe('${who} rolls');
    expect(renderLog('', {})).toBe('');
    expect(renderLog(undefined, undefined)).toBe('');
  });
});

describe('bga_list_tables', () => {
  const list = (tables: unknown, tableorder?: unknown) => ok({ tables, ...(tableorder ? { tableorder } : {}) });

  it('asks for MY tables in play (status is required, or BGA times out)', async () => {
    const { transport } = await call(
      { [LIST_PATH]: list({}), [GAMEDATAS]: ok({ data: cantstopGamedatas }) },
      'bga_list_tables',
    );
    expect(transport.apiCalls.map((c) => c.path)).toEqual([`${LIST_PATH}?playersfilter=${USER_ID}&status=play`]);
  });

  it('PHP [] for "no tables" is an empty list, not an error', async () => {
    const { result } = await call({ [LIST_PATH]: list([]) }, 'bga_list_tables');
    expect(result.isError).toBeFalsy();
    const p = body(result) as { tables: unknown[]; count: number };
    expect(p.tables).toEqual([]);
    expect(p.count).toBe(0);
  });

  it('projects each table, follows tableorder, and reads whose turn it is from gamedatas', async () => {
    const other = tableRecord({ id: '900000002', game_name: 'pickomino', game_id: '2437', unranked: '0' });
    const routes = {
      [LIST_PATH]: list({ [String(TABLE_ID)]: tableRecord(), '900000002': other }, ['900000002', String(TABLE_ID)]),
      [GAMEDATAS]: ok({ data: cantstopGamedatas }),
      '/1/pickomino/pickomino/gamedatas.html': ok({
        data: {
          players: { [OPPONENT_ID]: { player_id: OPPONENT_ID, name: 'PlayerTwo' } },
          gamestate: { id: 4, active_player: OPPONENT_ID },
          gamestates: { '4': { name: 'playerTurn', type: 'activeplayer' } },
        },
      }),
    };
    const { result, transport } = await call(routes, 'bga_list_tables');
    const p = body(result) as { tables: Array<Record<string, unknown>>; your_turn: number };
    expect(p.tables.map((t) => t.id)).toEqual(['900000002', String(TABLE_ID)]);
    const [pick, cant] = p.tables;
    expect(pick).toMatchObject({ game: 'pickomino', ranked: true, turn: 'waiting', active_player: OPPONENT_ID, active_player_name: 'PlayerTwo', state_name: 'playerTurn' });
    expect(cant).toMatchObject({
      id: String(TABLE_ID),
      game: 'cantstop',
      game_id: '11',
      status: 'play',
      gameserver: '1',
      ranked: false,
      max_player: '2',
      progression: '12',
      turn: 'yours',
      active_player: USER_ID,
      state_name: 'continueChoice',
    });
    expect(cant!.players).toEqual([
      { id: USER_ID, name: 'PlayerOne', table_order: '1', me: true },
      { id: OPPONENT_ID, name: 'PlayerTwo', table_order: '2' },
    ]);
    expect(cant).not.toHaveProperty('options'); // compact drops options
    expect(p.your_turn).toBe(1);
    expect(transport.apiCalls.map((c) => c.path)).toContain(`${GAMEDATAS}?table=${TABLE_ID}`);
  });

  it('a state where several players act at once is "everyone", and a gamedatas failure is "unknown"', async () => {
    const routes = {
      [LIST_PATH]: list({ [String(TABLE_ID)]: tableRecord(), '900000003': tableRecord({ id: '900000003', game_name: 'downforce' }) }),
      [GAMEDATAS]: ok({
        data: { gamestate: { id: 20, active_player: USER_ID }, gamestates: { '20': { name: 'bet', type: 'multipleactiveplayer' } } },
      }),
      '/1/downforce/downforce/gamedatas.html': { status: 500, body: 'oops' },
    };
    const { result } = await call(routes, 'bga_list_tables');
    const p = body(result) as { tables: Array<Record<string, unknown>> };
    const byId = Object.fromEntries(p.tables.map((t) => [t.id, t]));
    expect(byId[String(TABLE_ID)]).toMatchObject({ turn: 'everyone', state_name: 'bet' });
    expect(byId['900000003']).toMatchObject({ turn: 'unknown' });
  });

  describe('counts a table as yours wherever you or one of your hot-seat seats still has to act', () => {
    const HS = '1000009';
    const hotseatTable = (id: string) =>
      tableRecord({
        id,
        players: {
          [USER_ID]: { fullname: 'PlayerOne', table_order: '1' },
          [HS]: { fullname: '_hotseat01', table_order: '2' },
        },
      });
    const multi = (multiactive: string[]) => ({
      gamestate: { id: 20, active_player: OPPONENT_ID, multiactive },
      gamestates: { '20': { name: 'bet', type: 'multipleactiveplayer' } },
    });
    const listOne = async (rec: Record<string, unknown>, gd: unknown, view?: string) => {
      const { result } = await call(
        { [LIST_PATH]: list({ [String(rec.id)]: rec }), [GAMEDATAS]: ok({ data: gd }) },
        'bga_list_tables',
        view ? { view } : {},
      );
      return result;
    };

    it('a multi-active state where you are still to act is your turn', async () => {
      const p = body(await listOne(tableRecord(), multi([USER_ID, OPPONENT_ID]))) as { tables: Array<Record<string, unknown>>; your_turn: number };
      expect(p.tables[0]).toMatchObject({ turn: 'yours', seat: 'you', state_name: 'bet' });
      expect(p.your_turn).toBe(1);
    });

    it('a multi-active state where only a hot-seat seat is still to act is your turn (seat hotseat)', async () => {
      const p = body(await listOne(hotseatTable(String(TABLE_ID)), multi([HS, OPPONENT_ID]))) as { tables: Array<Record<string, unknown>>; your_turn: number };
      expect(p.tables[0]).toMatchObject({ turn: 'yours', seat: 'hotseat' });
      expect(p.your_turn).toBe(1);
    });

    it('a multi-active state where none of your seats is still to act waits on the others', async () => {
      const p = body(await listOne(hotseatTable(String(TABLE_ID)), multi([OPPONENT_ID]))) as { tables: Array<Record<string, unknown>>; your_turn: number };
      expect(p.tables[0]).toMatchObject({ turn: 'waiting' });
      expect(p.your_turn).toBe(0);
    });

    it("a hot-seat seat's turn is yours (seat hotseat), first in the brief view", async () => {
      const gd = { ...cantstopGamedatas, gamestate: { ...(cantstopGamedatas.gamestate as object), active_player: HS } };
      const p = body(await listOne(hotseatTable(String(TABLE_ID)), gd)) as { tables: Array<Record<string, unknown>>; your_turn: number };
      expect(p.tables[0]).toMatchObject({ turn: 'yours', seat: 'hotseat', active_player: HS });
      expect(p.your_turn).toBe(1);
      await h!.harness.close();
      const b = body(await listOne(hotseatTable(String(TABLE_ID)), gd, 'brief')) as { data: string[] };
      expect(b.data[0]).toMatch(/your turn \(hot seat\)$/);
    });

    it('a real opponent at a hot-seat table is still waiting', async () => {
      const gd = { ...cantstopGamedatas, gamestate: { ...(cantstopGamedatas.gamestate as object), active_player: OPPONENT_ID } };
      const p = body(await listOne(hotseatTable(String(TABLE_ID)), gd)) as { tables: Array<Record<string, unknown>>; your_turn: number };
      expect(p.tables[0]).toMatchObject({ turn: 'waiting', active_player: OPPONENT_ID });
      expect(p.your_turn).toBe(0);
    });
  });

  it('view full keeps the table record as sent (options included)', async () => {
    const { result } = await call(
      { [LIST_PATH]: list({ [String(TABLE_ID)]: tableRecord() }), [GAMEDATAS]: ok({ data: cantstopGamedatas }) },
      'bga_list_tables',
      { view: 'full' },
    );
    const p = body(result) as { tables: Array<Record<string, unknown>> };
    expect(p.tables[0]).toMatchObject({ options: { '201': '0' }, unranked: '1', turn: 'yours' });
  });

  it('view brief: one line per table, your turn first, "-- none" when empty', async () => {
    const routes = {
      [LIST_PATH]: list({ [String(TABLE_ID)]: tableRecord({ unranked: '0' }) }),
      [GAMEDATAS]: ok({ data: cantstopGamedatas }),
    };
    let r = await call(routes, 'bga_list_tables', { view: 'brief' });
    let p = body(r.result) as { data: string[] };
    expect(p.data).toEqual([`cantstop table ${TABLE_ID} (ranked) — no date — your turn`]);
    for (const l of p.data) expect(l.length).toBeLessThanOrEqual(120);
    await h!.harness.close();
    r = await call({ [LIST_PATH]: list([]) }, 'bga_list_tables', { view: 'brief' });
    p = body(r.result) as { data: string[] };
    expect(p.data).toEqual(['-- none']);
  });

  it('checks whose turn on at most 10 tables, and says so for the rest', async () => {
    const tables: Record<string, unknown> = {};
    for (let i = 0; i < 12; i++) tables[String(TABLE_ID + i)] = tableRecord({ id: String(TABLE_ID + i) });
    const { result, transport } = await call(
      { [LIST_PATH]: list(tables), [GAMEDATAS]: ok({ data: cantstopGamedatas }) },
      'bga_list_tables',
    );
    expect(transport.apiCalls.filter((c) => c.path.startsWith(GAMEDATAS))).toHaveLength(10);
    const p = body(result) as { tables: Array<Record<string, unknown>>; turn_note?: string };
    expect(p.tables.filter((t) => t.turn === 'not checked')).toHaveLength(2);
    expect(p.turn_note).toMatch(/first 10 tables/);
  });
});

describe('bga_list_tables include_open (tables not yet started)', () => {
  const list = (tables: unknown) => ok({ tables });
  const byStatus = (play: unknown, open: unknown) => (init: { path: string }) => {
    const q = new URLSearchParams(init.path.split('?')[1]);
    return q.get('status') === 'open' ? open : play;
  };

  it('also asks for MY open tables, merges them without duplicates, and does not read a turn at them', async () => {
    const openRec = tableRecord({ id: '900000005', status: 'asyncopen', gameserver: undefined });
    const routes = {
      [LIST_PATH]: byStatus(
        list({ [String(TABLE_ID)]: tableRecord() }),
        list({ [String(TABLE_ID)]: tableRecord(), '900000005': openRec }),
      ),
      [GAMEDATAS]: ok({ data: cantstopGamedatas }),
    };
    const { result, transport } = await call(routes, 'bga_list_tables', { include_open: true });
    const lists = transport.apiCalls.filter((c) => c.path.startsWith(LIST_PATH)).map((c) => c.path);
    expect(lists).toEqual([`${LIST_PATH}?playersfilter=${USER_ID}&status=play`, `${LIST_PATH}?playersfilter=${USER_ID}&status=open`]);
    const p = body(result) as { tables: Array<Record<string, unknown>>; count: number };
    expect(p.tables.map((t) => t.id)).toEqual([String(TABLE_ID), '900000005']);
    expect(p.count).toBe(2);
    expect(p.tables[1]).toMatchObject({ status: 'asyncopen', turn: 'not started' });
    expect(transport.apiCalls.filter((c) => c.path.startsWith(GAMEDATAS))).toHaveLength(1);
  });

  it('brief view says "not started"', async () => {
    const routes = {
      [LIST_PATH]: byStatus(list([]), list({ '900000005': tableRecord({ id: '900000005', status: 'open' }) })),
    };
    const { result } = await call(routes, 'bga_list_tables', { include_open: true, view: 'brief' });
    const p = body(result) as { data: string[] };
    expect(p.data).toEqual(['cantstop table 900000005 (unranked) — no date — not started']);
  });

  it('a failed open-table read still returns the tables in play, with a note', async () => {
    const routes = {
      [LIST_PATH]: byStatus(list({ [String(TABLE_ID)]: tableRecord() }), { status: '0', error: 'Timeout' }),
      [GAMEDATAS]: ok({ data: cantstopGamedatas }),
    };
    const { result } = await call(routes, 'bga_list_tables', { include_open: true });
    expect(result.isError).toBeFalsy();
    const p = body(result) as { tables: Array<Record<string, unknown>>; open_note?: string };
    expect(p.tables.map((t) => t.id)).toEqual([String(TABLE_ID)]);
    expect(p.open_note).toMatch(/open tables/);
  });

  it('brief view: a failed open-table read is an "-- error:" note after the tables in play, in the BGA envelope', async () => {
    const routes = {
      [LIST_PATH]: byStatus(list({ [String(TABLE_ID)]: tableRecord({ unranked: '0' }) }), { status: '0', error: 'Timeout' }),
      [GAMEDATAS]: ok({ data: cantstopGamedatas }),
    };
    const { result } = await call(routes, 'bga_list_tables', { include_open: true, view: 'brief' });
    const p = body(result) as { data: string[]; note: string; untrusted_content: boolean };
    expect(p.data).toEqual([
      `cantstop table ${TABLE_ID} (ranked) — no date — your turn`,
      '-- error: your open tables could not be read: only tables in play are listed',
    ]);
    expect(p.untrusted_content).toBe(true);
    expect(p.note).toMatch(/^Player names, table details and game-log text below come from Board Game Arena/);
  });
});

describe('bga_get_table', () => {
  it('reads one table record and projects it, with the end reason when archived', async () => {
    const rec = tableRecord({ status: 'archive', result: { endgame_reason: 'didntstart_players_left' } });
    const { result, transport } = await call({ [TABLE_PATH]: ok(rec) }, 'bga_get_table', { table_id: TABLE_ID });
    expect(transport.apiCalls.map((c) => c.path)).toEqual([`${TABLE_PATH}?id=${TABLE_ID}`]);
    expect(body(result)).toMatchObject({
      id: String(TABLE_ID),
      game: 'cantstop',
      status: 'archive',
      ranked: false,
      endgame_reason: 'didntstart_players_left',
      url: `https://boardgamearena.com/1/cantstop?table=${TABLE_ID}`,
    });
  });

  it('surfaces a BGA failure envelope as a tool error', async () => {
    const { result, text } = await call(
      { [TABLE_PATH]: { status: '0', error: 'Unknown table' } },
      'bga_get_table',
      { table_id: 1 },
    );
    expect(result.isError).toBe(true);
    expect(text).toContain('Unknown table');
  });
});

describe('bga_get_game_state', () => {
  const routes = { [TABLE_PATH]: ok(tableRecord()), [GAMEDATAS]: ok({ data: cantstopGamedatas }) };

  it('resolves gameserver + game from the table record, then reads gamedatas', async () => {
    const { transport } = await call(routes, 'bga_get_game_state', { table_id: TABLE_ID });
    expect(transport.apiCalls.map((c) => c.path)).toEqual([
      `${TABLE_PATH}?id=${TABLE_ID}`,
      `${GAMEDATAS}?table=${TABLE_ID}`,
    ]);
  });

  it('brief (default): the state by name, whose turn, players, and the game fields', async () => {
    const { result } = await call(routes, 'bga_get_game_state', { table_id: TABLE_ID });
    const p = body(result);
    expect(p).toMatchObject({
      table_id: String(TABLE_ID),
      game: 'cantstop',
      ranked: false,
      state: { id: 3, name: 'continueChoice', type: 'activeplayer', active_player: USER_ID, active_player_name: 'PlayerOne', args: [] },
      your_turn: true,
      move_nbr: '32',
      playerorder: [1000001, 1000002],
    });
    expect((p.state as Record<string, unknown>).possibleactions).toEqual(['actContinueChoice']);
    expect(p.players).toEqual([
      { id: USER_ID, name: 'PlayerOne', score: '0', color: '008000', zombie: 0, eliminated: 0, me: true },
      { id: OPPONENT_ID, name: 'PlayerTwo', score: '0', color: 'ff0000', zombie: 0, eliminated: 0 },
    ]);
    // Game-specific fields pass through raw; the framework tables are not repeated.
    expect(p.game_data).toMatchObject({ columns: cantstopGamedatas.columns, required_column_count: 3 });
    expect(p.game_data).not.toHaveProperty('gamestates');
    expect(p.game_data).not.toHaveProperty('players');
  });

  it('brief: game data over 20,000 chars comes back as an outline with a pointer to bga_game_data', async () => {
    // A synthetic card catalogue big enough to bury the state (the cap bga_game_data uses).
    const cards = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [String(1000 + i), { name: `Card ${i}`, text: 'x'.repeat(60), cost: i % 7 }]));
    const big = { ...cantstopGamedatas, cards };
    expect(JSON.stringify(cards).length).toBeGreaterThan(20_000);
    const { result } = await call({ [TABLE_PATH]: ok(tableRecord()), [GAMEDATAS]: ok({ data: big }) }, 'bga_get_game_state', { table_id: TABLE_ID });
    const p = body(result);
    expect(p).not.toHaveProperty('game_data');
    const o = p.game_data_outline as Record<string, unknown>;
    expect(o.cards).toMatchObject({ type: 'object', size: 400, keys: expect.arrayContaining(['1000']), each: { keys: ['name', 'text', 'cost'] } });
    expect(o).toHaveProperty('columns');
    expect(o).not.toHaveProperty('gamestates');
    expect(String(p.game_data_note)).toMatch(/bga_game_data/);
    expect(String(p.game_data_note)).toMatch(/path/);
    // The state itself is still all there.
    expect(p.state).toMatchObject({ name: 'continueChoice' });
    expect(JSON.stringify(p).length).toBeLessThan(20_000);
    // view: "full" is unchanged: everything, as sent.
    await h!.harness.close();
    const full = body((await call({ [TABLE_PATH]: ok(tableRecord()), [GAMEDATAS]: ok({ data: big }) }, 'bga_get_game_state', { table_id: TABLE_ID, view: 'full' })).result);
    expect(full.cards).toEqual(cards);
  });

  it('full: gamedatas as sent, plus state_name', async () => {
    const { result } = await call(routes, 'bga_get_game_state', { table_id: TABLE_ID, view: 'full' });
    const p = body(result) as Record<string, unknown>;
    expect(p.state_name).toBe('continueChoice');
    expect(p.gamestates).toEqual(cantstopGamedatas.gamestates);
    expect(p.table).toMatchObject({ id: String(TABLE_ID), ranked: false });
  });

  it('refuses a table record whose gameserver or game would leave the game path', async () => {
    const { result, text, transport } = await call(
      { [TABLE_PATH]: ok(tableRecord({ gameserver: '../x' })) },
      'bga_get_game_state',
      { table_id: TABLE_ID },
    );
    expect(result.isError).toBe(true);
    expect(text).toMatch(/gameserver/);
    expect(transport.apiCalls).toHaveLength(1);
  });

  it('a finished (archived) table is a clear error, not a game-server call', async () => {
    const { result, text, transport } = await call(
      { [TABLE_PATH]: ok(tableRecord({ status: 'archive' })) },
      'bga_get_game_state',
      { table_id: TABLE_ID },
    );
    expect(result.isError).toBe(true);
    expect(text).toMatch(/finished/);
    expect(transport.apiCalls).toHaveLength(1);
  });

  it('a table with no gameserver yet (still in setup) is a clear error', async () => {
    const { result, text } = await call(
      { [TABLE_PATH]: ok(tableRecord({ gameserver: undefined, status: 'setup' })) },
      'bga_get_game_state',
      { table_id: TABLE_ID },
    );
    expect(result.isError).toBe(true);
    expect(text).toMatch(/setup/);
  });
});

describe('bga_get_history', () => {
  const routes = { [TABLE_PATH]: ok(tableRecord()), [HISTORY]: cantstopHistory };

  it('a finished (archived) table is a clear error before any game-server call', async () => {
    // Live 2026-12-01: a just-finished table's notificationHistory answers an HTML
    // page, and its archived log does not exist yet.
    const { result, text, transport } = await call(
      { [TABLE_PATH]: ok(tableRecord({ status: 'archive' })), [HISTORY]: cantstopHistory },
      'bga_get_history',
      { table_id: TABLE_ID },
    );
    expect(result.isError).toBe(true);
    expect(text).toMatch(/finished/);
    expect(text).not.toMatch(/Not signed in/);
    expect(transport.apiCalls).toHaveLength(1);
  });

  it('reads notificationHistory with the framework query', async () => {
    const { transport } = await call(routes, 'bga_get_history', { table_id: TABLE_ID });
    expect(transport.apiCalls.map((c) => c.path)).toEqual([
      `${TABLE_PATH}?id=${TABLE_ID}`,
      `${HISTORY}?table=${TABLE_ID}&from=0&privateinc=1&history=1`,
    ]);
  });

  it('compact: one entry per move, ISO time, rendered log lines and state changes', async () => {
    const { result } = await call(routes, 'bga_get_history', { table_id: TABLE_ID });
    const p = body(result) as { moves: Array<{ move_id: string; time: string; events: Array<Record<string, unknown>> }>; count: number };
    expect(p.count).toBe(4);
    expect(p.moves.map((m) => m.move_id)).toEqual(['1', '2', '3', '4']);
    expect(p.moves[0]!.time).toBe(new Date(1796173035 * 1000).toISOString());
    const first = p.moves[0]!.events;
    expect(first[0]).toEqual({ type: 'simpleNote', text: expect.stringContaining('Color of PlayerOne has been chosen') });
    expect(first[1]).toEqual({ type: 'gameStateChange', state: 'gameSetup' });
    expect(first[2]).toEqual({ type: 'gameStateChange', state: 10 });
    expect(first[3]).toMatchObject({ type: 'rollDice', text: 'PlayerOne rolls 2, 2, 4, 5' });
  });

  it('last N keeps only the newest moves', async () => {
    const { result } = await call(routes, 'bga_get_history', { table_id: TABLE_ID, last: 2 });
    const p = body(result) as { moves: Array<{ move_id: string }>; count: number; total: number };
    expect(p.moves.map((m) => m.move_id)).toEqual(['3', '4']);
    expect(p.total).toBe(4);
  });

  it('full: the moves as sent', async () => {
    const { result } = await call(routes, 'bga_get_history', { table_id: TABLE_ID, view: 'full' });
    const p = body(result) as { moves: unknown[] };
    expect(p.moves).toEqual(cantstopHistory.data.data);
  });
});

describe('projectMove log text', () => {
  it('drops tags without spacing and decodes numeric and named references', () => {
    const m = projectMove({
      move_id: '7',
      time: '0',
      data: [{ type: 'note', log: '${player_name}&#39;s turn: &quot;go&quot; &amp;lt;', args: { player_name: '<span style="x">Bob</span>' } }],
    });
    expect(m.events).toEqual([{ type: 'note', text: 'Bob\'s turn: "go" &lt;' }]);
  });
});
