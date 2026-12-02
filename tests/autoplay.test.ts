import { afterEach, describe, expect, it } from 'vitest';
import { parseToolResult } from '@chrischall/mcp-utils/test';
import { USER_ID, harnessFor, makeClient, ok, payload } from './helpers.js';
import { OPPONENT_ID, TABLE_ID, cantstopGamedatas, cantstopHistory, tableRecord } from './fixtures.js';
import { adviseCantStop } from '../src/games/cantstop.js';
import { tablePoller, waitForTurn, type WaitPoll } from '../src/tools/autoplay.js';
import { isInPlay } from '../src/tables.js';

// Synthetic tables and players only. No call here reaches Board Game Arena.

const TABLE_PATH = '/table/table/tableinfos.html';
const GAMEDATAS = '/1/cantstop/cantstop/gamedatas.html';
const ACT = (a: string) => `/1/cantstop/cantstop/${a}.html`;

let h: Awaited<ReturnType<typeof harnessFor>> | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const firstRoll = (cantstopHistory.data.data[0] as { data: Array<{ type: string; args: unknown }> }).data.find(
  (e) => e.type === 'rollDice',
)!.args as { dice: number[]; possibleMoves: unknown[] };

const withState = (id: number, args: unknown = [], active = USER_ID) => ({
  ...cantstopGamedatas,
  gamestate: { ...(cantstopGamedatas.gamestate as object), id, active_player: active, args },
});
const DICE_CHOICE = withState(5, { dice: firstRoll.dice, possibleMoves: firstRoll.possibleMoves });
const CONTINUE_CHOICE = withState(3);
const FAIL_CONFIRM = withState(8, { dice: [1, 1, 1, 1], possibleMoves: [] });

const routes = (gd: unknown, rec = tableRecord(), extra: Record<string, unknown> = {}) => ({
  [TABLE_PATH]: ok(rec),
  [GAMEDATAS]: ok({ data: gd }),
  ...extra,
});
const moves = (t: { apiCalls: Array<{ path: string }> }) => t.apiCalls.filter((c) => /\/act[A-Z]/.test(c.path));
const query = (path: string) => new URLSearchParams(path.split('?')[1]);

interface Preview {
  status: string;
  confirmToken: string;
  preview: Record<string, unknown>;
}

async function playBoth(gd: unknown, action: string) {
  h = await harnessFor(routes(gd, tableRecord(), { [ACT(action)]: ok(null) }));
  const first = parseToolResult<Preview>(await h.harness.callTool('bga_cantstop_play_recommended', { table_id: TABLE_ID }));
  expect(first.status).toBe('confirmation-required');
  expect(moves(h.transport)).toEqual([]);
  const res = await h.harness.callTool('bga_cantstop_play_recommended', {
    table_id: TABLE_ID,
    confirmToken: first.confirmToken,
  });
  expect(res.isError).toBeFalsy();
  return { first, sent: moves(h.transport) };
}

describe('bga_cantstop_play_recommended', () => {
  it('diceChoice: previews and then plays the advisor\'s top-ranked pairing', async () => {
    const top = adviseCantStop(DICE_CHOICE, USER_ID).dice_choices![0]!;
    const { first, sent } = await playBoth(DICE_CHOICE, 'actDiceChoice');
    expect(JSON.stringify(first.preview)).toContain(top.label);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.path.split('?')[0]).toBe(ACT('actDiceChoice'));
    expect(query(sent[0]!.path).get('combo_id')).toBe(String(top.combo_id));
    expect(query(sent[0]!.path).get('combo_side')).toBe(String(top.combo_side));
  });

  it('continueChoice: plays the continue-or-stop recommendation', async () => {
    const rec = adviseCantStop(CONTINUE_CHOICE, USER_ID).continue_or_stop!.recommendation;
    const { first, sent } = await playBoth(CONTINUE_CHOICE, 'actContinueChoice');
    expect(JSON.stringify(first.preview)).toMatch(rec === 'continue' ? /Roll again/ : /Stop/);
    expect(sent[0]!.path.split('?')[0]).toBe(ACT('actContinueChoice'));
    expect(query(sent[0]!.path).get('continue')).toBe(rec === 'continue' ? 'true' : 'false');
  });

  it('failConfirm: confirms the bust', async () => {
    const { first, sent } = await playBoth(FAIL_CONFIRM, 'actFailConfirm');
    expect(JSON.stringify(first.preview)).toMatch(/bust/i);
    expect(sent[0]!.path.split('?')[0]).toBe(ACT('actFailConfirm'));
  });

  it('refuses a RANKED table outright: no preview, no token, nothing sent', async () => {
    h = await harnessFor(routes(DICE_CHOICE, tableRecord({ unranked: '0' })));
    const res = (await h.harness.callTool('bga_cantstop_play_recommended', { table_id: TABLE_ID })) as { isError?: boolean };
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toMatch(/ranked/i);
    expect(JSON.stringify(res)).not.toMatch(/confirmToken/);
    expect(moves(h.transport)).toEqual([]);
  });

  it('refuses when the ranked flag is unknown', async () => {
    h = await harnessFor(routes(DICE_CHOICE, tableRecord({ unranked: undefined })));
    const res = (await h.harness.callTool('bga_cantstop_play_recommended', { table_id: TABLE_ID })) as { isError?: boolean };
    expect(res.isError).toBe(true);
  });

  it('hot seat: plays the active hot-seat seat\'s move with testuser=<seat>, advised from that seat', async () => {
    const HS = '1000009';
    const rec = tableRecord({
      players: {
        [USER_ID]: { fullname: 'PlayerOne', table_order: '1' },
        [HS]: { fullname: '_hotseat01', table_order: '2' },
      },
    });
    const gd = { ...DICE_CHOICE, gamestate: { ...(DICE_CHOICE.gamestate as object), active_player: HS } };
    h = await harnessFor(routes(gd, rec, { [ACT('actDiceChoice')]: ok(null) }));
    const first = parseToolResult<Preview>(await h.harness.callTool('bga_cantstop_play_recommended', { table_id: TABLE_ID }));
    expect(first.status).toBe('confirmation-required');
    expect(JSON.stringify(first.preview)).toMatch(/hot-seat/i);
    await h.harness.callTool('bga_cantstop_play_recommended', { table_id: TABLE_ID, confirmToken: first.confirmToken });
    const sent = moves(h.transport);
    expect(sent).toHaveLength(1);
    expect(query(sent[0]!.path).get('testuser')).toBe(HS);
  });

  it('a normal (non-hot-seat) opponent\'s turn is still refused', async () => {
    h = await harnessFor(routes(withState(5, { dice: firstRoll.dice, possibleMoves: firstRoll.possibleMoves }, OPPONENT_ID)));
    const res = (await h.harness.callTool('bga_cantstop_play_recommended', { table_id: TABLE_ID })) as { isError?: boolean };
    expect(res.isError).toBe(true);
  });

  it('your own move sends no testuser', async () => {
    const { sent } = await playBoth(FAIL_CONFIRM, 'actFailConfirm');
    expect(query(sent[0]!.path).has('testuser')).toBe(false);
  });

  it('refuses when it is not your turn', async () => {
    h = await harnessFor(routes(withState(5, { dice: firstRoll.dice, possibleMoves: firstRoll.possibleMoves }, OPPONENT_ID)));
    const res = (await h.harness.callTool('bga_cantstop_play_recommended', { table_id: TABLE_ID })) as { isError?: boolean };
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toMatch(/not your turn/i);
  });
});

describe('waitForTurn', () => {
  const clock = () => {
    let t = 0;
    return { now: () => t, sleep: async (ms: number) => void (t += ms) };
  };

  it('returns at once when it is already your turn', async () => {
    const c = clock();
    let polls = 0;
    const r = await waitForTurn({ poll: async (): Promise<WaitPoll> => (polls++, { kind: 'turn', turn: 'yours', state_name: 'diceChoice' }), timeoutMs: 60_000, intervalMs: 5_000, ...c });
    expect(r).toMatchObject({ your_turn: true, state_name: 'diceChoice', polls: 1, timed_out: false });
    expect(polls).toBe(1);
  });

  it('polls until your turn comes round', async () => {
    const c = clock();
    const seq: WaitPoll[] = [{ kind: 'turn', turn: 'waiting' }, { kind: 'turn', turn: 'waiting' }, { kind: 'turn', turn: 'yours', state_name: 'diceChoice' }];
    const r = await waitForTurn({ poll: async () => seq.shift()!, timeoutMs: 60_000, intervalMs: 5_000, ...c });
    expect(r).toMatchObject({ your_turn: true, polls: 3, waited_ms: 10_000 });
  });

  it('a state where everyone acts counts as needing you', async () => {
    const c = clock();
    const r = await waitForTurn({ poll: async () => ({ kind: 'turn', turn: 'everyone' }), timeoutMs: 1_000, intervalMs: 500, ...c });
    expect(r.your_turn).toBe(true);
  });

  it('stops when the game has ended', async () => {
    const c = clock();
    const r = await waitForTurn({ poll: async () => ({ kind: 'ended', status: 'archive', endgame_reason: 'normal_end' }), timeoutMs: 60_000, intervalMs: 5_000, ...c });
    expect(r).toMatchObject({ your_turn: false, ended: true, status: 'archive', endgame_reason: 'normal_end' });
  });

  it('times out with your_turn false', async () => {
    const c = clock();
    const r = await waitForTurn({ poll: async () => ({ kind: 'turn', turn: 'waiting' }), timeoutMs: 12_000, intervalMs: 5_000, ...c });
    expect(r).toMatchObject({ your_turn: false, timed_out: true });
    expect(r.waited_ms).toBeLessThanOrEqual(12_000);
  });

  it('a cancelled call stops waiting', async () => {
    const c = clock();
    const ac = new AbortController();
    let n = 0;
    const p = waitForTurn({
      poll: async () => {
        if (++n === 2) ac.abort();
        return { kind: 'turn', turn: 'waiting' };
      },
      timeoutMs: 60_000,
      intervalMs: 5_000,
      signal: ac.signal,
      ...c,
    });
    await expect(p).rejects.toThrow();
  });
});

describe('bga_wait_for_turn', () => {
  it('reads the table and returns your_turn with the state when it is your move', async () => {
    h = await harnessFor(routes(DICE_CHOICE));
    const p = payload(await h.harness.callTool('bga_wait_for_turn', { table_id: TABLE_ID, timeout_seconds: 5 })) as Record<string, unknown>;
    expect(p).toMatchObject({ table_id: String(TABLE_ID), your_turn: true, state_name: 'diceChoice' });
  });

  it('counts a hot-seat seat\'s turn as yours (seat: hotseat)', async () => {
    const HS = '1000009';
    const rec = tableRecord({ players: { [USER_ID]: { fullname: 'PlayerOne' }, [HS]: { fullname: '_hotseat01' } } });
    h = await harnessFor(routes(withState(5, { dice: firstRoll.dice, possibleMoves: firstRoll.possibleMoves }, HS), rec));
    const p = payload(await h.harness.callTool('bga_wait_for_turn', { table_id: TABLE_ID, timeout_seconds: 5 })) as Record<string, unknown>;
    expect(p).toMatchObject({ your_turn: true, seat: 'hotseat', active_player: HS });
  });

  it('a turn-based game in play (asyncplay) is not ended (live 2026-12-02: it was read as ended)', async () => {
    h = await harnessFor(routes(DICE_CHOICE, tableRecord({ status: 'asyncplay' })));
    const p = payload(await h.harness.callTool('bga_wait_for_turn', { table_id: TABLE_ID, timeout_seconds: 5 })) as Record<string, unknown>;
    expect(p).toMatchObject({ ended: false, your_turn: true, state_name: 'diceChoice' });
  });

  it('reports a finished table as ended', async () => {
    h = await harnessFor(routes(DICE_CHOICE, tableRecord({ status: 'archive', result: { endgame_reason: 'normal_end' } })));
    const p = payload(await h.harness.callTool('bga_wait_for_turn', { table_id: TABLE_ID, timeout_seconds: 5 })) as Record<string, unknown>;
    expect(p).toMatchObject({ ended: true, your_turn: false, endgame_reason: 'normal_end' });
  });
});

describe('isInPlay', () => {
  it('is true for play and asyncplay only', () => {
    expect(isInPlay('play')).toBe(true);
    expect(isInPlay('asyncplay')).toBe(true);
    for (const s of ['init', 'open', 'asyncinit', 'asyncopen', 'setup', 'finished', 'archive', undefined]) expect(isInPlay(s)).toBe(false);
  });
});

describe('waiting on a table that has not started', () => {
  const clock = () => {
    let t = 0;
    return { now: () => t, sleep: async (ms: number) => void (t += ms) };
  };
  const tableReads = (t: { apiCalls: Array<{ path: string }> }) => t.apiCalls.filter((c) => c.path.startsWith(TABLE_PATH)).length;
  const gdReads = (t: { apiCalls: Array<{ path: string }> }) => t.apiCalls.filter((c) => c.path.startsWith(GAMEDATAS)).length;

  for (const status of ['init', 'open', 'asyncinit', 'asyncopen', 'setup']) {
    it(`status ${status}: keeps polling the table record, and at the timeout says it has not started (not ended)`, async () => {
      const { client, transport } = makeClient({ [TABLE_PATH]: ok(tableRecord({ status })) });
      const r = await waitForTurn({ poll: tablePoller(client, TABLE_ID), timeoutMs: 12_000, intervalMs: 5_000, ...clock() });
      expect(r).toMatchObject({ ended: false, your_turn: false, timed_out: true, started: false, status, polls: 4 });
      expect(tableReads(transport)).toBe(4);
      expect(gdReads(transport)).toBe(0);
    });
  }

  it('a table that starts while waiting is then read for whose turn it is', async () => {
    const seq = ['asyncopen', 'asyncopen', 'asyncplay'];
    const { client } = makeClient({ [TABLE_PATH]: () => ok(tableRecord({ status: seq.shift() ?? 'asyncplay' })), [GAMEDATAS]: ok({ data: DICE_CHOICE }) });
    const r = await waitForTurn({ poll: tablePoller(client, TABLE_ID), timeoutMs: 60_000, intervalMs: 5_000, ...clock() });
    expect(r).toMatchObject({ your_turn: true, ended: false, polls: 3, state_name: 'diceChoice' });
    expect(r).not.toHaveProperty('started');
  });

  it('bga_wait_for_turn: a pre-start table times out with started false and a "not started" hint', async () => {
    h = await harnessFor({ [TABLE_PATH]: ok(tableRecord({ status: 'asyncopen' })) });
    const p = payload(await h.harness.callTool('bga_wait_for_turn', { table_id: TABLE_ID, timeout_seconds: 1 })) as Record<string, unknown>;
    expect(p).toMatchObject({ ended: false, your_turn: false, timed_out: true, started: false, status: 'asyncopen' });
    expect(String(p.next)).toMatch(/not started/i);
    expect(String(p.next)).not.toMatch(/over/i);
  });

  it('a finished table is ended', async () => {
    const { client } = makeClient({ [TABLE_PATH]: ok(tableRecord({ status: 'finished' })) });
    const r = await waitForTurn({ poll: tablePoller(client, TABLE_ID), timeoutMs: 60_000, intervalMs: 5_000, ...clock() });
    expect(r).toMatchObject({ ended: true, status: 'finished', polls: 1 });
  });
});

describe('bga_wait_for_turn request count', () => {
  const clock = () => {
    let t = 0;
    return { now: () => t, sleep: async (ms: number) => void (t += ms) };
  };
  const count = (t: { apiCalls: Array<{ path: string }> }, path: string) => t.apiCalls.filter((c) => c.path.startsWith(path)).length;
  const OPP_TURN = withState(5, { dice: firstRoll.dice, possibleMoves: firstRoll.possibleMoves }, OPPONENT_ID);

  it('reads the table record once, then only gamedatas on each poll', async () => {
    const seq = [OPP_TURN, OPP_TURN, OPP_TURN, DICE_CHOICE];
    const { client, transport } = makeClient({ [TABLE_PATH]: ok(tableRecord()), [GAMEDATAS]: () => ok({ data: seq.shift() }) });
    const r = await waitForTurn({ poll: tablePoller(client, TABLE_ID), timeoutMs: 60_000, intervalMs: 5_000, ...clock() });
    expect(r).toMatchObject({ your_turn: true, polls: 4 });
    expect(count(transport, TABLE_PATH)).toBe(1);
    expect(count(transport, GAMEDATAS)).toBe(4);
  });

  it('re-reads the table record at the game-end state, and reports the end', async () => {
    const gds = [OPP_TURN, withState(99, null, OPPONENT_ID)];
    const recs = [tableRecord(), tableRecord({ status: 'archive', result: { endgame_reason: 'normal_end' } })];
    const { client, transport } = makeClient({
      [TABLE_PATH]: () => ok(recs.shift()),
      [GAMEDATAS]: () => ok({ data: gds.shift() }),
    });
    const r = await waitForTurn({ poll: tablePoller(client, TABLE_ID), timeoutMs: 60_000, intervalMs: 5_000, ...clock() });
    expect(r).toMatchObject({ ended: true, status: 'archive', endgame_reason: 'normal_end', polls: 2 });
    expect(count(transport, TABLE_PATH)).toBe(2);
    expect(count(transport, GAMEDATAS)).toBe(2);
  });

  it('re-reads the table record when a gamedatas read fails, and reports the end', async () => {
    let n = 0;
    const recs = [tableRecord(), tableRecord({ status: 'archive' })];
    const { client, transport } = makeClient({
      [TABLE_PATH]: () => ok(recs.shift()),
      [GAMEDATAS]: () => (++n === 1 ? ok({ data: OPP_TURN }) : { status: 500, body: 'oops' }),
    });
    const r = await waitForTurn({ poll: tablePoller(client, TABLE_ID), timeoutMs: 60_000, intervalMs: 5_000, ...clock() });
    expect(r).toMatchObject({ ended: true, status: 'archive', polls: 2 });
    expect(count(transport, TABLE_PATH)).toBe(2);
  });

  it('a gamedatas failure at a table still in play is still an error', async () => {
    const { client } = makeClient({ [TABLE_PATH]: ok(tableRecord()), [GAMEDATAS]: { status: 500, body: 'oops' } });
    await expect(waitForTurn({ poll: tablePoller(client, TABLE_ID), timeoutMs: 60_000, intervalMs: 5_000, ...clock() })).rejects.toThrow();
  });

  it('a multi-active state where only a hot-seat seat is still to act is your turn', async () => {
    const HS = '1000009';
    const rec = tableRecord({ players: { [USER_ID]: { fullname: 'PlayerOne' }, [HS]: { fullname: '_hotseat01' } } });
    const gd = {
      gamestate: { id: 20, active_player: USER_ID, multiactive: [HS] },
      gamestates: { '20': { name: 'bet', type: 'multipleactiveplayer' } },
    };
    const { client } = makeClient({ [TABLE_PATH]: ok(rec), [GAMEDATAS]: ok({ data: gd }) });
    const r = await waitForTurn({ poll: tablePoller(client, TABLE_ID), timeoutMs: 60_000, intervalMs: 5_000, ...clock() });
    expect(r).toMatchObject({ your_turn: true, seat: 'hotseat', state_name: 'bet' });
  });
});
