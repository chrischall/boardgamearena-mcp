import { afterEach, describe, expect, it } from 'vitest';
import { parseToolResult } from '@chrischall/mcp-utils/test';
import { USER_ID, harnessFor, ok, payload } from './helpers.js';
import { OPPONENT_ID, TABLE_ID, cantstopGamedatas, cantstopHistory, frameworkGamedatas, tableRecord } from './fixtures.js';
import { optionsFromPossibleMoves } from '../src/games/cantstop.js';

// Hot seat: extra seats the signed-in user plays from the same account. BGA's client
// sends their moves with testuser=<seat id>. Synthetic tables only — no call reaches BGA.

const HS = '1000009';
const TABLE_PATH = '/table/table/tableinfos.html';
const gdPath = (g: string) => `/1/${g}/${g}/gamedatas.html`;
const act = (g: string, a: string) => `/1/${g}/${g}/${a}.html`;
const query = (path: string) => new URLSearchParams(path.split('?')[1]);

let h: Awaited<ReturnType<typeof harnessFor>> | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const hotseatRecord = (game: string, game_id: string, seat = '_hotseat01') =>
  tableRecord({
    game_name: game,
    game_id,
    players: {
      [USER_ID]: { fullname: 'PlayerOne', table_order: '1' },
      [HS]: { fullname: seat, table_order: '2' },
    },
  });

const activeIs = (who: string) => {
  const gd = frameworkGamedatas() as Record<string, unknown>;
  return { ...gd, gamestate: { ...(gd.gamestate as object), active_player: who } };
};

interface Preview {
  status: string;
  confirmToken: string;
  preview: Record<string, unknown>;
}

async function playTwice(game: string, gameId: string, action: string, tool: string, args: Record<string, unknown>, active = HS, seatName?: string) {
  h = await harnessFor({
    [TABLE_PATH]: ok(hotseatRecord(game, gameId, seatName)),
    [gdPath(game)]: ok({ data: activeIs(active) }),
    [act(game, action)]: ok(null),
  });
  const first = await h.harness.callTool(tool, args);
  if (first.isError) return { first, sent: [] as Array<{ path: string }> };
  const p = parseToolResult<Preview>(first);
  await h.harness.callTool(tool, { ...args, confirmToken: p.confirmToken });
  return { first: p, sent: h.transport.apiCalls.filter((c) => c.path.includes(`/${action}.html`)) };
}

describe('hot-seat seats play through every move tool', () => {
  it('Pickomino: the hot-seat seat\'s roll is sent with testuser=<seat>, and the preview says so', async () => {
    const { first, sent } = await playTwice('pickomino', '2437', 'RollDice', 'bga_pickomino_roll', { table_id: TABLE_ID, lastop: 5 });
    expect(JSON.stringify((first as Preview).preview)).toMatch(/hot-seat/i);
    expect((first as Preview).preview.turn).toBe('yours');
    expect(sent).toHaveLength(1);
    expect(query(sent[0]!.path).get('testuser')).toBe(HS);
  });

  it('Downforce: a hot-seat seat\'s move carries testuser', async () => {
    const { sent } = await playTwice('downforce', '1195', 'declineMovement', 'bga_downforce_decline_move', { table_id: TABLE_ID });
    expect(query(sent[0]!.path).get('testuser')).toBe(HS);
  });

  it('bga_perform_action: a hot-seat seat\'s action carries testuser', async () => {
    const { sent } = await playTwice('pickomino', '2437', 'failedAttempt', 'bga_perform_action', {
      table_id: TABLE_ID,
      action: 'failedAttempt',
      args: { lastop: 9 },
    });
    expect(query(sent[0]!.path).get('testuser')).toBe(HS);
  });

  it('your own move sends no testuser', async () => {
    const { sent } = await playTwice('pickomino', '2437', 'RollDice', 'bga_pickomino_roll', { table_id: TABLE_ID, lastop: 5 }, USER_ID);
    expect(sent).toHaveLength(1);
    expect(query(sent[0]!.path).has('testuser')).toBe(false);
  });

  it('a real opponent\'s turn is still refused', async () => {
    h = await harnessFor({
      [TABLE_PATH]: ok(tableRecord({ game_name: 'pickomino', game_id: '2437' })),
      [gdPath('pickomino')]: ok({ data: activeIs(OPPONENT_ID) }),
    });
    const res = await h.harness.callTool('bga_pickomino_roll', { table_id: TABLE_ID, lastop: 5 });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toMatch(/not your turn/i);
  });

  it('a player merely named like a hot seat without the leading underscore is not one', async () => {
    const { first } = await playTwice('pickomino', '2437', 'RollDice', 'bga_pickomino_roll', { table_id: TABLE_ID, lastop: 5 }, HS, 'hotseat01');
    expect((first as { isError?: boolean }).isError).toBe(true);
  });

  describe('a state where several players act at once (multipleactiveplayer)', () => {
    const multi = (active: string, multiactive: string[]) => {
      const gd = frameworkGamedatas({ type: 'multipleactiveplayer', active }) as Record<string, unknown>;
      return { ...gd, gamestate: { ...(gd.gamestate as object), multiactive } };
    };
    const run = async (gd: unknown) => {
      h = await harnessFor({
        [TABLE_PATH]: ok(hotseatRecord('downforce', '1195')),
        [gdPath('downforce')]: ok({ data: gd }),
        [act('downforce', 'passAuction')]: ok(null),
      });
      const args = { table_id: TABLE_ID, pass: true };
      const first = await h.harness.callTool('bga_downforce_bid', args);
      if (first.isError) return { first, sent: [] as Array<{ path: string }>, gds: [] as string[] };
      const p = parseToolResult<Preview>(first);
      await h.harness.callTool('bga_downforce_bid', { ...args, confirmToken: p.confirmToken });
      return {
        first,
        sent: h.transport.apiCalls.filter((c) => c.path.includes('/passAuction.html')),
        gds: h.transport.apiCalls.filter((c) => c.path.includes('/gamedatas.html')).map((c) => c.path),
      };
    };

    it('you play first while you are still to act, even when active_player names the hot seat', async () => {
      const { sent } = await run(multi(HS, [HS, USER_ID]));
      expect(sent).toHaveLength(1);
      expect(query(sent[0]!.path).has('testuser')).toBe(false);
    });

    it('once you have acted, the hot seat still to act plays (even when active_player names you)', async () => {
      const { sent } = await run(multi(USER_ID, [HS]));
      expect(query(sent[0]!.path).get('testuser')).toBe(HS);
    });

    it('a hot seat\'s move reads gamedatas as that seat (its own hand is private)', async () => {
      const { gds } = await run(multi(USER_ID, [HS]));
      expect(gds.some((p) => query(p).get('testuser') === HS)).toBe(true);
    });

    it('refused when none of your seats is still to act', async () => {
      const { first } = await run(multi(USER_ID, [OPPONENT_ID]));
      expect(first.isError).toBe(true);
      expect(JSON.stringify(first)).toMatch(/already/i);
    });
  });

  describe("Can't Stop: the hand-picked move tools and the advice play the hot-seat seat to move", () => {
    const firstRoll = (cantstopHistory.data.data[0] as { data: Array<{ type: string; args: unknown }> }).data.find(
      (e) => e.type === 'rollDice',
    )!.args as { dice: number[]; possibleMoves: unknown[] };
    const cantstopState = (id: number, args: unknown, active: string) => ({
      ...cantstopGamedatas,
      gamestate: { ...(cantstopGamedatas.gamestate as object), id, active_player: active, args },
    });
    const top = optionsFromPossibleMoves(firstRoll.possibleMoves)[0]!;

    async function playCantStop(gd: unknown, action: string, tool: string, args: Record<string, unknown>) {
      h = await harnessFor({
        [TABLE_PATH]: ok(hotseatRecord('cantstop', '11')),
        [gdPath('cantstop')]: ok({ data: gd }),
        [act('cantstop', action)]: ok(null),
      });
      const first = await h.harness.callTool(tool, args);
      expect(first.isError).toBeFalsy();
      const p = parseToolResult<Preview>(first);
      expect(JSON.stringify(p.preview)).toMatch(/hot-seat/i);
      await h.harness.callTool(tool, { ...args, confirmToken: p.confirmToken });
      return h.transport.apiCalls.filter((c) => c.path.includes(`/${action}.html`));
    }

    it('bga_cantstop_choose_dice', async () => {
      const gd = cantstopState(5, { dice: firstRoll.dice, possibleMoves: firstRoll.possibleMoves }, HS);
      const sent = await playCantStop(gd, 'actDiceChoice', 'bga_cantstop_choose_dice', {
        table_id: TABLE_ID,
        combo_id: top.combo_id,
        combo_side: top.combo_side,
      });
      expect(sent).toHaveLength(1);
      expect(query(sent[0]!.path).get('testuser')).toBe(HS);
    });

    it('bga_cantstop_continue', async () => {
      const sent = await playCantStop(cantstopState(3, [], HS), 'actContinueChoice', 'bga_cantstop_continue', {
        table_id: TABLE_ID,
        choice: 'stop',
      });
      expect(sent).toHaveLength(1);
      expect(query(sent[0]!.path).get('testuser')).toBe(HS);
    });

    it('bga_cantstop_confirm_bust', async () => {
      const gd = cantstopState(8, { dice: [1, 1, 1, 1], possibleMoves: [] }, HS);
      const sent = await playCantStop(gd, 'actFailConfirm', 'bga_cantstop_confirm_bust', { table_id: TABLE_ID });
      expect(sent).toHaveLength(1);
      expect(query(sent[0]!.path).get('testuser')).toBe(HS);
    });

    it('bga_cantstop_advise says it is your turn and advises from the hot-seat seat', async () => {
      h = await harnessFor({
        [TABLE_PATH]: ok(hotseatRecord('cantstop', '11')),
        [gdPath('cantstop')]: ok({ data: cantstopState(3, [], HS) }),
      });
      const p = payload(await h.harness.callTool('bga_cantstop_advise', { table_id: TABLE_ID }));
      expect(p.your_turn).toBe(true);
      expect(JSON.stringify(p)).not.toMatch(/not your turn/i);
      expect(String(p.seat)).toMatch(/hot-seat/i);
      expect(p.next_tool).toMatch(/bga_cantstop_continue/);
    });

    it("a real opponent's turn is still refused", async () => {
      h = await harnessFor({
        [TABLE_PATH]: ok(hotseatRecord('cantstop', '11')),
        [gdPath('cantstop')]: ok({ data: cantstopState(3, [], OPPONENT_ID) }),
      });
      const res = await h.harness.callTool('bga_cantstop_continue', { table_id: TABLE_ID, choice: 'stop' });
      expect(res.isError).toBe(true);
      expect(JSON.stringify(res)).toMatch(/not your turn/i);
    });
  });

  it('bga_perform_action refuses a caller-supplied testuser (the tool picks the seat)', async () => {
    h = await harnessFor({
      [TABLE_PATH]: ok(hotseatRecord('pickomino', '2437')),
      [gdPath('pickomino')]: ok({ data: activeIs(USER_ID) }),
    });
    const res = await h.harness.callTool('bga_perform_action', {
      table_id: TABLE_ID,
      action: 'RollDice',
      args: { lastop: 5, testuser: HS },
    });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toMatch(/testuser/);
  });
});
