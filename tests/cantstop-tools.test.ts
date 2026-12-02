import { afterEach, describe, expect, it } from 'vitest';
import { parseToolResult } from '@chrischall/mcp-utils/test';
import { USER_ID, TOKEN, harnessFor, ok, payload } from './helpers.js';
import { OPPONENT_ID, TABLE_ID, cantstopGamedatas, cantstopHistory, tableRecord } from './fixtures.js';

// Synthetic tables and players only. No call here reaches Board Game Arena.

const TABLE_PATH = '/table/table/tableinfos.html';
const GAMEDATAS = '/1/cantstop/cantstop/gamedatas.html';
const ACT = (a: string) => `/1/cantstop/cantstop/${a}.html`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let h: Awaited<ReturnType<typeof harnessFor>> | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

/** The live first roll of the game, as diceChoice args. */
const firstRoll = (cantstopHistory.data.data[0] as { data: Array<{ type: string; args: unknown }> }).data.find(
  (e) => e.type === 'rollDice',
)!.args as { dice: number[]; possibleMoves: unknown[] };

const withState = (id: number, args: unknown = [], active = USER_ID) => ({
  ...cantstopGamedatas,
  gamestate: { ...(cantstopGamedatas.gamestate as object), id, active_player: active, args },
});
const DICE_CHOICE = withState(5, { dice: firstRoll.dice, possibleMoves: firstRoll.possibleMoves });
const FAIL_CONFIRM = withState(8, { dice: [1, 1, 1, 1], possibleMoves: [] });

function routes(gd: unknown, rec = tableRecord(), extra: Record<string, unknown> = {}) {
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

const moves = (t: { apiCalls: Array<{ path: string }> }) => t.apiCalls.filter((c) => /\/act[A-Z]/.test(c.path));

describe('bga_cantstop_advise', () => {
  it('reads the table and its gamedatas and returns the advice inside the untrusted envelope', async () => {
    const t = await setup(routes(cantstopGamedatas));
    const res = await t.harness.callTool('bga_cantstop_advise', { table_id: TABLE_ID });
    expect(res.isError).toBeFalsy();
    const p = payload(res) as Record<string, unknown>;
    expect(p.untrusted_content).toBe(true);
    const text = JSON.stringify(p);
    expect(text).toContain('continueChoice');
    expect(text).toContain('"recommendation":"continue"');
    expect(text).toContain('"ranked":false');
    expect(t.transport.apiCalls.map((c) => c.path)).toEqual([
      `${TABLE_PATH}?id=${TABLE_ID}`,
      `${GAMEDATAS}?table=${TABLE_ID}`,
    ]);
  });

  it('warns loudly on a RANKED table', async () => {
    const t = await setup(routes(cantstopGamedatas, tableRecord({ unranked: '0' })));
    const text = JSON.stringify(payload(await t.harness.callTool('bga_cantstop_advise', { table_id: TABLE_ID })));
    expect(text).toContain('"ranked":true');
    expect(text).toMatch(/RANKED/);
    expect(text).toMatch(/cheating|breaks BGA/i);
  });

  it('ranks a what-if roll when dice are given', async () => {
    const t = await setup(routes(cantstopGamedatas));
    const text = JSON.stringify(
      payload(await t.harness.callTool('bga_cantstop_advise', { table_id: TABLE_ID, dice: [1, 3, 4, 4] })),
    );
    expect(text).toContain('Progress on 4 and 8');
  });

  it('refuses a table that is not Can\'t Stop', async () => {
    const t = await setup({
      [TABLE_PATH]: ok(tableRecord({ game_name: 'pickomino' })),
    });
    const res = await t.harness.callTool('bga_cantstop_advise', { table_id: TABLE_ID });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toMatch(/not Can't Stop/);
  });

  it('rejects dice outside 1-6', async () => {
    const t = await setup(routes(cantstopGamedatas));
    const res = await t.harness.callTool('bga_cantstop_advise', { table_id: TABLE_ID, dice: [0, 3, 4, 7] });
    expect(res.isError).toBe(true);
  });
});

describe('bga_cantstop_choose_dice', () => {
  const args = { table_id: TABLE_ID, combo_id: 1 };

  it('phase 1 previews (table, ranked flag, the move) and sends nothing', async () => {
    const t = await setup(routes(DICE_CHOICE));
    const first = parseToolResult<Preview>(await t.harness.callTool('bga_cantstop_choose_dice', args));
    expect(first.status).toBe('confirmation-required');
    expect(typeof first.confirmToken).toBe('string');
    const shown = JSON.stringify(first.preview);
    expect(shown).toContain('Progress on 6 and 7');
    expect(shown).toContain('"ranked":false');
    expect(shown).toMatch(/unranked/i);
    expect(moves(t.transport)).toEqual([]);
  });

  it('carries no "not yet live" caveat: actDiceChoice was seen to work live (2026-12-01)', async () => {
    const t = await setup(routes(DICE_CHOICE));
    const first = parseToolResult<Preview>(await t.harness.callTool('bga_cantstop_choose_dice', args));
    expect(first.preview).not.toHaveProperty('caveat');
  });

  it('the preview says RANKED, with the BGA rules warning, on a ranked table', async () => {
    const t = await setup(routes(DICE_CHOICE, tableRecord({ unranked: '0' })));
    const first = parseToolResult<Preview>(await t.harness.callTool('bga_cantstop_choose_dice', args));
    const shown = JSON.stringify(first.preview);
    expect(shown).toContain('"ranked":true');
    expect(shown).toMatch(/RANKED/);
  });

  it('phase 2 sends actDiceChoice with combo_id, combo_side, a fresh lock, the table and noerrortracking', async () => {
    const t = await setup(routes(DICE_CHOICE, undefined, { [ACT('actDiceChoice')]: ok(null) }));
    const first = parseToolResult<Preview>(await t.harness.callTool('bga_cantstop_choose_dice', args));
    const res = await t.harness.callTool('bga_cantstop_choose_dice', { ...args, confirmToken: first.confirmToken });
    expect(res.isError).toBeFalsy();
    const sent = moves(t.transport);
    expect(sent).toHaveLength(1);
    const [path, qs] = sent[0]!.path.split('?');
    expect(path).toBe(ACT('actDiceChoice'));
    const q = new URLSearchParams(qs);
    expect([...q.keys()]).toEqual(['combo_id', 'combo_side', 'lock', 'table', 'noerrortracking']);
    expect(q.get('combo_id')).toBe('1');
    expect(q.get('combo_side')).toBe('0');
    expect(q.get('lock')).toMatch(UUID);
    expect(q.get('table')).toBe(String(TABLE_ID));
    expect(q.get('noerrortracking')).toBe('true');
    expect((sent[0] as { headers?: Record<string, string> }).headers?.['X-Request-Token']).toBe(TOKEN);
    expect(JSON.stringify(res)).toMatch(/sent/);
  });

  it('a move whose state changed since the preview is refused (the token binds move_nbr)', async () => {
    let gd: Record<string, unknown> = DICE_CHOICE;
    const t = await setup({
      [TABLE_PATH]: ok(tableRecord()),
      [GAMEDATAS]: () => ok({ data: gd }),
      [ACT('actDiceChoice')]: ok(null),
    });
    const first = parseToolResult<Preview>(await t.harness.callTool('bga_cantstop_choose_dice', args));
    gd = { ...DICE_CHOICE, notifications: { last_packet_id: '40', move_nbr: '40' } };
    const res = await t.harness.callTool('bga_cantstop_choose_dice', { ...args, confirmToken: first.confirmToken });
    expect(JSON.stringify(res)).toMatch(/DRAFT_CHANGED|changed/);
    expect(moves(t.transport)).toEqual([]);
  });

  it('refuses a pairing BGA does not offer, and side 1 of a pairing that moves both', async () => {
    const t = await setup(routes(DICE_CHOICE));
    const bad = await t.harness.callTool('bga_cantstop_choose_dice', { table_id: TABLE_ID, combo_id: 5 });
    expect(bad.isError).toBe(true);
    const side1 = await t.harness.callTool('bga_cantstop_choose_dice', { table_id: TABLE_ID, combo_id: 1, combo_side: 1 });
    expect(side1.isError).toBe(true);
    expect(JSON.stringify(side1)).toMatch(/both/);
    expect(moves(t.transport)).toEqual([]);
  });

  it('refuses when the table is not waiting on a dice choice, or it is not your turn', async () => {
    const t1 = await setup(routes(cantstopGamedatas));
    const wrongState = await t1.harness.callTool('bga_cantstop_choose_dice', args);
    expect(wrongState.isError).toBe(true);
    expect(JSON.stringify(wrongState)).toMatch(/continueChoice/);
    await t1.harness.close();
    h = undefined;
    const t2 = await setup(routes(withState(5, DICE_CHOICE.gamestate.args, OPPONENT_ID)));
    const notMine = await t2.harness.callTool('bga_cantstop_choose_dice', args);
    expect(notMine.isError).toBe(true);
    expect(JSON.stringify(notMine)).toMatch(/not your turn/i);
  });

  it('a 5xx after the move was sent is reported as an unknown outcome, not an error to retry', async () => {
    const t = await setup(routes(DICE_CHOICE, undefined, { [ACT('actDiceChoice')]: { status: 502, body: 'bad gateway' } }));
    const first = parseToolResult<Preview>(await t.harness.callTool('bga_cantstop_choose_dice', args));
    const res = await t.harness.callTool('bga_cantstop_choose_dice', { ...args, confirmToken: first.confirmToken });
    expect(res.isError).toBeFalsy();
    const text = JSON.stringify(res);
    expect(text).toContain('unknown');
    expect(text).toMatch(/bga_get_game_state|bga_cantstop_advise/);
  });
});

describe('bga_cantstop_continue', () => {
  it('"continue" previews the bust odds and sends continue=true', async () => {
    const t = await setup(routes(cantstopGamedatas, undefined, { [ACT('actContinueChoice')]: ok(null) }));
    const args = { table_id: TABLE_ID, choice: 'continue' };
    const first = parseToolResult<Preview>(await t.harness.callTool('bga_cantstop_continue', args));
    expect(JSON.stringify(first.preview)).toMatch(/bust/i);
    expect(moves(t.transport)).toEqual([]);
    await t.harness.callTool('bga_cantstop_continue', { ...args, confirmToken: first.confirmToken });
    const sent = moves(t.transport);
    expect(sent).toHaveLength(1);
    const q = new URLSearchParams(sent[0]!.path.split('?')[1]);
    expect(sent[0]!.path.split('?')[0]).toBe(ACT('actContinueChoice'));
    expect(q.get('continue')).toBe('true');
  });

  it('"stop" sends continue=false', async () => {
    const t = await setup(routes(cantstopGamedatas, undefined, { [ACT('actContinueChoice')]: ok(null) }));
    const args = { table_id: TABLE_ID, choice: 'stop' };
    const first = parseToolResult<Preview>(await t.harness.callTool('bga_cantstop_continue', args));
    await t.harness.callTool('bga_cantstop_continue', { ...args, confirmToken: first.confirmToken });
    expect(new URLSearchParams(moves(t.transport)[0]!.path.split('?')[1]).get('continue')).toBe('false');
  });

  it('refuses outside continueChoice', async () => {
    const t = await setup(routes(DICE_CHOICE));
    const res = await t.harness.callTool('bga_cantstop_continue', { table_id: TABLE_ID, choice: 'stop' });
    expect(res.isError).toBe(true);
  });
});

describe('bga_cantstop_confirm_bust', () => {
  it('previews the bust and, with the token, sends actFailConfirm with no game args', async () => {
    const t = await setup(routes(FAIL_CONFIRM, undefined, { [ACT('actFailConfirm')]: ok(null) }));
    const args = { table_id: TABLE_ID };
    const first = parseToolResult<Preview>(await t.harness.callTool('bga_cantstop_confirm_bust', args));
    expect(JSON.stringify(first.preview)).toMatch(/lost/);
    await t.harness.callTool('bga_cantstop_confirm_bust', { ...args, confirmToken: first.confirmToken });
    const sent = moves(t.transport);
    expect(sent).toHaveLength(1);
    expect([...new URLSearchParams(sent[0]!.path.split('?')[1]).keys()]).toEqual(['lock', 'table', 'noerrortracking']);
  });

  it('refuses when the turn is not a bust', async () => {
    const t = await setup(routes(cantstopGamedatas));
    const res = await t.harness.callTool('bga_cantstop_confirm_bust', { table_id: TABLE_ID });
    expect(res.isError).toBe(true);
  });
});

describe('descriptions', () => {
  it('every Can\'t Stop tool warns that outside help in ranked play breaks BGA rules', async () => {
    const t = await setup({});
    const tools = (await t.harness.client.listTools()).tools.filter((x) => x.name.startsWith('bga_cantstop_'));
    expect(tools.map((x) => x.name).sort()).toEqual([
      'bga_cantstop_advise',
      'bga_cantstop_choose_dice',
      'bga_cantstop_confirm_bust',
      'bga_cantstop_continue',
      'bga_cantstop_play_recommended',
    ]);
    for (const tool of tools) {
      expect(tool.description, tool.name).toMatch(/RANKED/);
      expect(tool.description, tool.name).toMatch(/unranked/);
    }
  });
});
