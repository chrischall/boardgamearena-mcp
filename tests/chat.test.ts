import { afterEach, describe, expect, it } from 'vitest';
import { confirmPreview, parseToolResult, type ConfirmPreview } from '@chrischall/mcp-utils/test';
import { USER_ID, harnessFor, ok } from './helpers.js';
import { OPPONENT_ID, TABLE_ID, tableRecord } from './fixtures.js';
import { CHAT_CAVEAT, chatCursor, chatText, parseChatCursor, parseChatHistory, privateStatusNote } from '../src/tools/chat.js';

// Synthetic players and messages only. No call here reaches Board Game Arena.

const P = {
  one: '/table/table/tableinfos.html',
  say: '/table/table/say.html',
  sayPrivate: '/table/table/say_private.html',
  history: '/table/table/chatHistory.html',
};

/** BGA's chatHistory answer shape (ly_metasite.js / main bundle): history entries with HTML text. */
const HISTORY = {
  type: 'table',
  id: String(TABLE_ID),
  status: 'ok',
  history: [
    { id: '2', player_id: USER_ID, player_name: 'PlayerOne', text: 'gl &amp; hf <b>!</b>', time: '1765400060' },
    { id: '1', player_id: OPPONENT_ID, player_name: 'PlayerTwo', text: 'hello<br/>there', time: '1765400000' },
    { id: '3', player_id: '0', player_name: '', text: '', time: '1765400100' },
  ],
};

let h: Awaited<ReturnType<typeof harnessFor>> | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const sends = (t: { apiCalls: Array<{ path: string; method: string; body?: string; headers?: Record<string, string> }> }) =>
  t.apiCalls.filter((c) => [P.say, P.sayPrivate].includes(c.path.split('?')[0]!));

interface Preview {
  confirmToken: string;
  preview: Record<string, unknown>;
}

async function confirmed(args: Record<string, unknown>) {
  const first = (await confirmPreview(h!.harness, 'bga_send_chat', args)) as ConfirmPreview & Preview;
  expect(sends(h!.transport)).toEqual([]);
  const res = await h!.harness.callTool('bga_send_chat', { ...args, confirmToken: first.confirmToken });
  return { first, res, body: parseToolResult<Record<string, unknown>>(res) };
}

describe('chat parsing', () => {
  it('turns message HTML into plain text', () => {
    expect(chatText('a<br>b &lt;3 <a href="x">link</a>')).toBe('a b <3 link');
  });

  it('reads history entries oldest first, marks yours, and drops lines with no text', () => {
    expect(parseChatHistory(HISTORY, USER_ID)).toEqual([
      {
        id: '1',
        time: new Date(1765400000 * 1000).toISOString(),
        time_unix: 1765400000,
        player_id: OPPONENT_ID,
        from_you: false,
        player_name: 'PlayerTwo',
        text: 'hello there',
      },
      {
        id: '2',
        time: new Date(1765400060 * 1000).toISOString(),
        time_unix: 1765400060,
        player_id: USER_ID,
        from_you: true,
        player_name: 'PlayerOne',
        text: 'gl & hf !',
      },
    ]);
    expect(parseChatHistory({ history: [] }, USER_ID)).toEqual([]);
    expect(parseChatHistory(null, USER_ID)).toEqual([]);
  });

  it('builds and reads the paging cursor', () => {
    expect(chatCursor([])).toBeUndefined();
    expect(chatCursor([{ text: 'x' }])).toBeUndefined();
    expect(
      chatCursor([
        { id: 'a', time_unix: 10, text: 'x' },
        { id: 'b', time_unix: 10, text: 'y' },
        { id: 'c', time_unix: 11, text: 'z' },
      ]),
    ).toBe('10:a,b');
    expect(chatCursor([{ time_unix: 10, text: 'no id' }])).toBe('10');
    expect(parseChatCursor(1765400200)).toEqual({ time: 1765400200, seen: [] });
    expect(parseChatCursor('1765400200')).toEqual({ time: 1765400200, seen: [] });
    expect(parseChatCursor('10:a,b')).toEqual({ time: 10, seen: ['a', 'b'] });
    expect(parseChatCursor('soon')).toBeUndefined();
    expect(parseChatCursor('0')).toBeUndefined();
  });

  it('says what a private chat status means', () => {
    expect(privateStatusNote('underage').refuse).toBeDefined();
    expect(privateStatusNote('admin').refuse).toBeDefined();
    expect(privateStatusNote('newchat').warning).toMatch(/unsolicited/);
    expect(privateStatusNote('newchattoconfirm').note).toBeDefined();
    expect(privateStatusNote('ok')).toEqual({});
  });
});

describe('bga_get_chat', () => {
  it('reads a table chat (type=table, no all=true: BGA refuses that to players) inside the untrusted envelope', async () => {
    h = await harnessFor({ [P.history]: ok(HISTORY) });
    const res = await h.harness.callTool('bga_get_chat', { table_id: TABLE_ID });
    expect(JSON.stringify(res)).toMatch(/not from\s+the user|untrusted/i);
    const body = parseToolResult<{ count: number; messages: Array<{ text: string }>; older_before: string }>(res);
    expect(body.count).toBe(2);
    expect(body.messages.map((m) => m.text)).toEqual(['hello there', 'gl & hf !']);
    // The cursor names the boundary second and the messages already shown from it.
    expect(body.older_before).toBe('1765400000:1');
    const call = h.transport.apiCalls.find((c) => c.path.startsWith(P.history))!;
    expect(call.method).toBe('GET');
    expect(Object.fromEntries(new URLSearchParams(call.path.split('?')[1]))).toEqual({
      type: 'table',
      id: String(TABLE_ID),
    });
  });

  it('pages a private chat back with before, keeps the newest `limit`, and reports its status', async () => {
    h = await harnessFor({ [P.history]: ok({ ...HISTORY, type: 'privatechat', status: 'newchattoconfirm' }) });
    const body = parseToolResult<Record<string, unknown> & { messages: Array<{ id: string }> }>(
      await h.harness.callTool('bga_get_chat', { player_id: Number(OPPONENT_ID), before: 1765400200, limit: 1 }),
    );
    expect(body.messages.map((m) => m.id)).toEqual(['2']);
    expect(body).toMatchObject({ chat: 'player', player_id: OPPONENT_ID, more_in_this_page: 1, chat_status: 'newchattoconfirm' });
    expect(body.chat_note).toBeDefined();
    const q = h.transport.apiCalls.find((c) => c.path.startsWith(P.history))!.path.split('?')[1];
    expect(Object.fromEntries(new URLSearchParams(q))).toEqual({ type: 'privatechat', id: OPPONENT_ID, before: '1765400200' });
  });

  it('pages back without losing a message that shares the boundary second', async () => {
    // Page 1 showed id 1 (second 1765400000) and newer. Id 0 was sent in the same second
    // but fell outside the page. A strict `before=1765400000` would skip it forever, so
    // the tool asks for one second later and drops what it already showed.
    const page2 = {
      ...HISTORY,
      history: [
        { id: '1', player_id: OPPONENT_ID, player_name: 'PlayerTwo', text: 'hello', time: '1765400000' },
        { id: '0', player_id: OPPONENT_ID, player_name: 'PlayerTwo', text: 'same second', time: '1765400000' },
        { id: '9', player_id: OPPONENT_ID, player_name: 'PlayerTwo', text: 'too new', time: '1765400001' },
        { id: '-1', player_id: OPPONENT_ID, player_name: 'PlayerTwo', text: 'older', time: '1765399990' },
      ],
    };
    h = await harnessFor({ [P.history]: ok(page2) });
    const body = parseToolResult<{ messages: Array<{ id: string }>; older_before: string }>(
      await h.harness.callTool('bga_get_chat', { table_id: TABLE_ID, before: '1765400000:1' }),
    );
    expect(body.messages.map((m) => m.id)).toEqual(['-1', '0']);
    expect(body.older_before).toBe('1765399990:-1');
    const q = h.transport.apiCalls.find((c) => c.path.startsWith(P.history))!.path.split('?')[1];
    expect(new URLSearchParams(q).get('before')).toBe('1765400001');
  });

  it('refuses a malformed before cursor without calling BGA', async () => {
    h = await harnessFor({ [P.history]: ok(HISTORY) });
    expect((await h.harness.callTool('bga_get_chat', { table_id: TABLE_ID, before: 'yesterday' })).isError).toBe(true);
    expect(h.transport.apiCalls.filter((c) => c.path.startsWith(P.history))).toEqual([]);
  });

  it('wants exactly one of table_id and player_id', async () => {
    h = await harnessFor({ [P.history]: ok(HISTORY) });
    expect((await h.harness.callTool('bga_get_chat', {})).isError).toBe(true);
    expect((await h.harness.callTool('bga_get_chat', { table_id: TABLE_ID, player_id: 5 })).isError).toBe(true);
    expect(h.transport.apiCalls.filter((c) => c.path.startsWith(P.history))).toEqual([]);
  });
});

describe('bga_send_chat', () => {
  it('previews first (no names, the exact message; no caveat: verified live), then POSTs {table, msg} as a form', async () => {
    h = await harnessFor({ [P.one]: ok(tableRecord()), [P.say]: ok(null) });
    const { first, body } = await confirmed({ table_id: TABLE_ID, message: 'good game\nthanks!' });
    expect(first.preview).toMatchObject({ to: 'everyone at the table', message: 'good game thanks!' });
    expect(first.preview.caveat).toBeUndefined();
    expect(first.preview.table).toMatchObject({ id: String(TABLE_ID) });
    expect(first.preview.table).toHaveProperty('ranked');
    expect(JSON.stringify(first.preview)).not.toContain('PlayerTwo');
    const [sent, ...rest] = sends(h.transport);
    expect(rest).toEqual([]);
    expect(sent!.method).toBe('POST');
    expect(sent!.path).toBe(P.say);
    expect(sent!.headers).toMatchObject({ 'Content-Type': expect.stringMatching(/x-www-form-urlencoded/) });
    expect(Object.fromEntries(new URLSearchParams(sent!.body))).toEqual({ table: String(TABLE_ID), msg: 'good game thanks!' });
    expect(body).toMatchObject({ status: 'sent', chat: 'table', table_id: String(TABLE_ID), message: 'good game thanks!' });
  });

  it('sends a private message as {to, msg}, warning first when there is no conversation yet', async () => {
    h = await harnessFor({ [P.history]: ok({ status: 'newchat', history: [] }), [P.sayPrivate]: ok(null) });
    const { first, body } = await confirmed({ player_id: Number(OPPONENT_ID), message: 'rematch?' });
    expect(first.preview).toMatchObject({ player_id: OPPONENT_ID, chat_status: 'newchat', message: 'rematch?', caveat: CHAT_CAVEAT });
    expect(first.preview.warning).toMatch(/unsolicited/);
    const [sent] = sends(h.transport);
    expect(sent!.path).toBe(P.sayPrivate);
    expect(Object.fromEntries(new URLSearchParams(sent!.body))).toEqual({ to: OPPONENT_ID, msg: 'rematch?' });
    expect(body).toMatchObject({ status: 'sent', chat: 'player', player_id: OPPONENT_ID });
  });

  it('refuses where BGA forbids the chat, and to yourself, sending nothing', async () => {
    h = await harnessFor({ [P.history]: ok({ status: 'underage', history: [] }), [P.sayPrivate]: ok(null) });
    expect((await h.harness.callTool('bga_send_chat', { player_id: Number(OPPONENT_ID), message: 'hi' })).isError).toBe(true);
    expect((await h.harness.callTool('bga_send_chat', { player_id: Number(USER_ID), message: 'hi' })).isError).toBe(true);
    expect((await h.harness.callTool('bga_send_chat', { table_id: TABLE_ID, message: ' \n ' })).isError).toBe(true);
    expect(sends(h.transport)).toEqual([]);
  });

  it('a 5xx after sending is "unknown", pointing at bga_get_chat rather than a resend', async () => {
    h = await harnessFor({ [P.one]: ok(tableRecord()), [P.say]: { status: 502, body: 'Bad gateway' } });
    const { body } = await confirmed({ table_id: TABLE_ID, message: 'hi' });
    expect(body.status).toBe('unknown');
    expect(String(body.warning)).toContain('bga_get_chat');
    expect(sends(h.transport)).toHaveLength(1);
  });

  it('a refusal envelope is an error, not a sent message', async () => {
    h = await harnessFor({ [P.one]: ok(tableRecord()), [P.say]: { status: 200, body: JSON.stringify({ status: '0', error: 'You cannot chat here' }) } });
    const first = (await confirmPreview(h.harness, 'bga_send_chat', { table_id: TABLE_ID, message: 'hi' })) as ConfirmPreview & Preview;
    const res = await h.harness.callTool('bga_send_chat', { table_id: TABLE_ID, message: 'hi', confirmToken: first.confirmToken });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toContain('You cannot chat here');
    expect(JSON.stringify(res)).toContain('POST /table/table/say.html');
  });
});
