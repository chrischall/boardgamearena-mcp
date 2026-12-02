import { afterEach, describe, expect, it } from 'vitest';
import { parseToolResult } from '@chrischall/mcp-utils/test';
import { harnessFor, ok } from './helpers.js';
import { OPPONENT_ID, TABLE_ID, frameworkGamedatas, tableRecord } from './fixtures.js';

// Synthetic tables and players only. No call here reaches Board Game Arena.

const TABLE_PATH = '/table/table/tableinfos.html';
const GAMEDATAS = '/1/downforce/downforce/gamedatas.html';
const ACT = (a: string) => `/1/downforce/downforce/${a}.html`;

const ENDPOINTS = [
  'placeAuction',
  'passAuction',
  'placeSpeedCard',
  'moveCar',
  'declineMovement',
  'keepPower',
  'jokerColorchosen',
  'betColorchosen',
  'colorToRemoveChosen',
  'movementOrderChosen',
];

let h: Awaited<ReturnType<typeof harnessFor>> | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const dfRecord = (over: Record<string, unknown> = {}) => tableRecord({ game_name: 'downforce', game_id: '1195', ...over });

function routes(gd: unknown = frameworkGamedatas(), rec = dfRecord()) {
  const acts = Object.fromEntries(ENDPOINTS.map((a) => [ACT(a), ok(null)]));
  return { [TABLE_PATH]: ok(rec), [GAMEDATAS]: ok({ data: gd }), ...acts };
}

interface Preview {
  status: string;
  confirmToken: string;
  preview: Record<string, unknown>;
}

const sentMoves = (t: { apiCalls: Array<{ path: string }> }) =>
  t.apiCalls.filter((c) => ENDPOINTS.some((a) => c.path.startsWith(`${ACT(a)}?`)));

/** Preview, confirm, and return the one request sent: [action, query]. */
async function play(tool: string, args: Record<string, unknown>, gd?: unknown, rec?: Record<string, unknown>) {
  h = await harnessFor(routes(gd, rec));
  const first = parseToolResult<Preview>(await h.harness.callTool(tool, args));
  expect(first.status, JSON.stringify(first)).toBe('confirmation-required');
  expect(sentMoves(h.transport)).toEqual([]);
  const res = await h.harness.callTool(tool, { ...args, confirmToken: first.confirmToken });
  expect(res.isError, JSON.stringify(res)).toBeFalsy();
  const sent = sentMoves(h.transport);
  expect(sent).toHaveLength(1);
  const [path, qs] = sent[0]!.path.split('?');
  const action = path!.split('/').pop()!.replace(/\.html$/, '');
  const q = new URLSearchParams(qs);
  const game = Object.fromEntries([...q.entries()].filter(([k]) => !['lock', 'table', 'noerrortracking'].includes(k)));
  return { action, game, first };
}

describe('bga_downforce_bid', () => {
  it('a card bids (placeAuction {card})', async () => {
    const { action, game } = await play('bga_downforce_bid', { table_id: TABLE_ID, card: '17' });
    expect(action).toBe('placeAuction');
    expect(game).toEqual({ card: '17' });
  });

  it('pass:true passes (passAuction {})', async () => {
    const { action, game } = await play('bga_downforce_bid', { table_id: TABLE_ID, pass: true });
    expect(action).toBe('passAuction');
    expect(game).toEqual({});
  });

  it('needs exactly one of card or pass', async () => {
    h = await harnessFor(routes());
    const none = await h.harness.callTool('bga_downforce_bid', { table_id: TABLE_ID });
    expect(none.isError).toBe(true);
    const both = await h.harness.callTool('bga_downforce_bid', { table_id: TABLE_ID, card: '3', pass: true });
    expect(both.isError).toBe(true);
    expect(sentMoves(h.transport)).toEqual([]);
  });
});

describe('bga_downforce_play_speed_card', () => {
  it('sends placeSpeedCard {card_id}', async () => {
    const { action, game } = await play('bga_downforce_play_speed_card', { table_id: TABLE_ID, card_id: 55 });
    expect(action).toBe('placeSpeedCard');
    expect(game).toEqual({ card_id: '55' });
  });
});

describe('bga_downforce_move_car', () => {
  it('sends moveCar {color, destination} and use_best only when given', async () => {
    const a = await play('bga_downforce_move_car', { table_id: TABLE_ID, color: 'red', destination: 'c12' });
    expect(a.action).toBe('moveCar');
    expect(a.game).toEqual({ color: 'red', destination: 'c12' });
    await h!.harness.close();
    h = undefined;
    const b = await play('bga_downforce_move_car', { table_id: TABLE_ID, color: 'red', destination: 'c12', use_best: true });
    expect(b.game).toEqual({ color: 'red', destination: 'c12', use_best: 'true' });
  });
});

describe('bga_downforce_decline_move', () => {
  it('sends declineMovement {}', async () => {
    const { action, game } = await play('bga_downforce_decline_move', { table_id: TABLE_ID });
    expect(action).toBe('declineMovement');
    expect(game).toEqual({});
  });
});

describe('bga_downforce_choose', () => {
  it.each([
    ['power', 'keepPower', 'power'],
    ['joker_color', 'jokerColorchosen', 'color'],
    ['bet_color', 'betColorchosen', 'color'],
    ['color_to_remove', 'colorToRemoveChosen', 'color'],
    ['movement_order', 'movementOrderChosen', 'order'],
  ])('%s sends %s {%s}', async (choice, endpoint, key) => {
    const { action, game } = await play('bga_downforce_choose', { table_id: TABLE_ID, choice, value: 'inverse' });
    expect(action).toBe(endpoint);
    expect(game).toEqual({ [key]: 'inverse' });
  });
});

describe('guards', () => {
  it('the preview says RANKED on a ranked table', async () => {
    const { first } = await play('bga_downforce_decline_move', { table_id: TABLE_ID }, undefined, dfRecord({ unranked: '0' }));
    const shown = JSON.stringify(first.preview);
    expect(shown).toContain('"ranked":true');
    expect(shown).toMatch(/RANKED/);
    expect(shown).toContain('Downforce');
  });

  it('refuses another game\'s table and someone else\'s turn', async () => {
    h = await harnessFor(routes(undefined, tableRecord()));
    const wrong = await h.harness.callTool('bga_downforce_decline_move', { table_id: TABLE_ID });
    expect(wrong.isError).toBe(true);
    expect(JSON.stringify(wrong)).toMatch(/not Downforce/);
    await h.harness.close();
    h = await harnessFor(routes(frameworkGamedatas({ active: OPPONENT_ID })));
    const notMine = await h.harness.callTool('bga_downforce_decline_move', { table_id: TABLE_ID });
    expect(notMine.isError).toBe(true);
    expect(JSON.stringify(notMine)).toMatch(/not your turn/i);
  });

  it('allows a move when everyone is active (an auction can be simultaneous)', async () => {
    const gd = frameworkGamedatas({ active: OPPONENT_ID, type: 'multipleactiveplayer' });
    const { action } = await play('bga_downforce_bid', { table_id: TABLE_ID, pass: true }, gd);
    expect(action).toBe('passAuction');
  });

  it('every Downforce tool warns about ranked play; the moves a live game used say so, the others keep the caveat', async () => {
    h = await harnessFor({});
    const tools = (await h.harness.client.listTools()).tools.filter((x) => x.name.startsWith('bga_downforce_'));
    expect(tools.map((x) => x.name).sort()).toEqual([
      'bga_downforce_bid',
      'bga_downforce_choose',
      'bga_downforce_decline_move',
      'bga_downforce_move_car',
      'bga_downforce_play_speed_card',
    ]);
    const byName = Object.fromEntries(tools.map((x) => [x.name, x.description ?? '']));
    for (const tool of tools) {
      expect(tool.description, tool.name).toMatch(/RANKED/);
      expect(tool.description, tool.name).toMatch(/unranked/);
    }
    for (const name of ['bga_downforce_bid', 'bga_downforce_play_speed_card', 'bga_downforce_move_car']) {
      expect(byName[name], name).toMatch(/Live-verified/);
      expect(byName[name], name).not.toMatch(/NOT yet live-verified/);
    }
    expect(byName.bga_downforce_decline_move).toMatch(/NOT yet live-verified/);
    expect(byName.bga_downforce_choose).toMatch(/joker_color.*bet_color.*live-verified/s);
    expect(byName.bga_downforce_choose).toMatch(/NOT yet live-verified/);
  });

  it('a speed card is named by its type_arg, which the descriptions say', async () => {
    h = await harnessFor({});
    const tools = (await h.harness.client.listTools()).tools;
    for (const name of ['bga_downforce_bid', 'bga_downforce_play_speed_card']) {
      expect(JSON.stringify(tools.find((t) => t.name === name)), name).toMatch(/type_arg/);
    }
  });
});

describe('Downforce previews carry the caveat only for unseen moves', () => {
  const caveatOf = async (tool: string, args: Record<string, unknown>) => {
    const { first } = await play(tool, { table_id: TABLE_ID, ...args });
    await h?.harness.close();
    h = undefined;
    return first.preview.caveat;
  };

  it('verified: bid, pass, speed card, move car, joker colour, bet colour', async () => {
    expect(await caveatOf('bga_downforce_bid', { card: '35' })).toBeUndefined();
    expect(await caveatOf('bga_downforce_bid', { pass: true })).toBeUndefined();
    expect(await caveatOf('bga_downforce_play_speed_card', { card_id: '35' })).toBeUndefined();
    expect(await caveatOf('bga_downforce_move_car', { color: 'Black', destination: 11 })).toBeUndefined();
    expect(await caveatOf('bga_downforce_choose', { choice: 'joker_color', value: 'Blue' })).toBeUndefined();
    expect(await caveatOf('bga_downforce_choose', { choice: 'bet_color', value: 'Green' })).toBeUndefined();
  });

  it('unseen: decline, power, colour to remove, movement order', async () => {
    expect(await caveatOf('bga_downforce_decline_move', {})).toBeDefined();
    expect(await caveatOf('bga_downforce_choose', { choice: 'power', value: 'Bold' })).toBeDefined();
    expect(await caveatOf('bga_downforce_choose', { choice: 'color_to_remove', value: 'Red' })).toBeDefined();
    expect(await caveatOf('bga_downforce_choose', { choice: 'movement_order', value: 'inverse' })).toBeDefined();
  });
});
