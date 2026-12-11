// Chat: read and send messages at a table, or privately to one player.
//
// Wire facts, from BGA's own site code (ly_metasite.js and the svelte main bundle, release
// 261210-1047, read 2026-12-11). Verified live 2026-12-11 (the owner's account, a friendly hot-seat
// Pickomino table): the table send and the table history read. The private send is not yet seen to
// succeed live, so its preview keeps CHAT_CAVEAT:
// - send at a table: POST table/table/say.html {table, msg} — the chat window's input
//   (`sendMessage`: baseparams + msg, ajaxcall "post"). On a game page whose chat lives on the
//   game server, BGA's client also posts the same form to /<game>/<game>/say.html (and the first
//   post then carries no_notif=1); the lobby's table chat window posts to table/table/say.html alone.
// - send to a player: POST table/table/say_private.html {to, msg}.
// - history: GET table/table/chatHistory.html {type, id} (the latest messages) or {type, id, before}
//   (`before` = the oldest message's time, for older pages). `type` is "table" or "privatechat" (a
//   player, id = their user id). Live: data = {type, id, history: [{id, player_id, player_name, type:
//   "chat", time (Unix s, a string), is_new, text (HTML)}]}. BGA's table log and report views add
//   all=true, which BGA refused live for a player ("Access restricted": moderators only).
//   A private chat's data also carries `status`.
//   A private chat's status says whether you may talk: "underage" (BGA forbids it), "admin" (BGA
//   staff: use the contact page), "newchat" (no conversation yet: an unsolicited message can get you
//   blocked and hurt your reputation), "newchattoconfirm" (they wrote first; not yet accepted).
//
// Messages are other players' free text: reads return through bgaResult's untrusted envelope. The send
// preview carries no other player's text (no names, no history), only ids and the user's own message.

import {
  McpToolError,
  confirmTokenParam,
  confirmWrite,
  minifiedResult,
  toolAnnotations,
  unknownOutcomeReason,
  writeOrUnknown,
} from '@chrischall/mcp-utils';
import { decodeHtmlEntities } from '@chrischall/mcp-utils/scrape';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { phpAssoc, type BgaClient, type QueryValue } from '../client.js';
import { getTableRecord } from '../tables.js';
import { RANKED_WARNING, bgaResult, untrustedDescription } from '../view.js';
import { bgaMeta } from './hints.js';
import { readAnnotations } from './common.js';
import { GATE, asRec, str } from './moves.js';
import { safeTableView, scalarAnswer } from './table-setup.js';

import type { Rec } from '../records.js';

export const CHAT_PATHS = {
  table: 'table/table/say.html',
  player: 'table/table/say_private.html',
  history: 'table/table/chatHistory.html',
} as const;

/** The longest message the tool sends (BGA's own limit is not documented; its input is one line). */
export const MAX_MESSAGE = 500;

/** Said in every send preview until a message has been seen to go through live. */
export const CHAT_CAVEAT =
  'This request comes from Board Game Arena\'s own site code and has not yet been seen to succeed live from ' +
  'this server: check the chat on the site (or with bga_get_chat) after.';

type Channel = { kind: 'table'; id: string } | { kind: 'player'; id: string };

const playerIdArg = z.coerce
  .number()
  .int()
  .positive()
  .describe('A player\'s BGA user id (a player id from bga_get_table, or the number in their profile URL ?id=).');
const tableIdOpt = z.coerce
  .number()
  .int()
  .positive()
  .describe('The BGA table id — the number after "table=" in the game page URL, or an id from bga_list_tables.');

/** Exactly one of table_id / player_id names the conversation. */
function channelOf(a: { table_id?: number | undefined; player_id?: number | undefined }): Channel {
  if ((a.table_id === undefined) === (a.player_id === undefined)) {
    throw new McpToolError('Give exactly one of table_id (the table\'s chat) or player_id (a private chat).', {});
  }
  return a.table_id !== undefined ? { kind: 'table', id: String(a.table_id) } : { kind: 'player', id: String(a.player_id) };
}

const historyType = (c: Channel) => (c.kind === 'table' ? 'table' : 'privatechat');

/** A chat message's HTML as plain text (tags dropped, entities decoded, whitespace folded). */
export function chatText(html: string): string {
  return decodeHtmlEntities(html.replace(/<br\s*\/?>/gi, ' ').replace(/<[^<>]*>/g, '')).replace(/\s+/g, ' ').trim();
}

export interface ChatMessage {
  id?: string;
  time?: string;
  time_unix?: number;
  player_id?: string;
  player_name?: string;
  from_you?: boolean;
  text: string;
}

/** BGA's history entries as messages, oldest first. Entries with no text (system lines) are left out. */
export function parseChatHistory(data: unknown, me: string): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const raw of Object.values(phpAssoc(asRec(data).history))) {
    const e = asRec(raw);
    const text = typeof e.text === 'string' ? chatText(e.text) : '';
    if (!text) continue;
    const t = Number(e.time);
    const pid = str(e.player_id);
    out.push({
      ...(str(e.id) !== undefined ? { id: str(e.id) } : {}),
      ...(Number.isFinite(t) && t > 0 ? { time: new Date(t * 1000).toISOString(), time_unix: t } : {}),
      ...(pid !== undefined ? { player_id: pid, from_you: pid === me } : {}),
      ...(typeof e.player_name === 'string' ? { player_name: e.player_name } : {}),
      text,
    });
  }
  return out.sort((a, b) => (a.time_unix ?? 0) - (b.time_unix ?? 0));
}

/**
 * The paging cursor: `<unix s>` or `<unix s>:<id>,<id>…`, naming the oldest second shown and
 * the messages already shown from it. BGA's `before` is a whole second, and whether it is
 * strict is not known, so a bare time could skip (strict) or repeat (inclusive) the other
 * messages of that second. With the ids, the next read asks for one second later and drops
 * what was shown: nothing is lost either way. BGA ids are numeric; an id the cursor
 * cannot carry leaves the bare time.
 */
export function chatCursor(messages: readonly ChatMessage[]): string | undefined {
  const t = messages[0]?.time_unix;
  if (t === undefined) return undefined;
  const ids = messages.filter((m) => m.time_unix === t).map((m) => m.id);
  const safe = ids.every((id): id is string => id !== undefined && /^[\w-]+$/.test(id));
  return safe && ids.length > 0 ? `${t}:${ids.join(',')}` : String(t);
}

/** Reads a cursor from {@link chatCursor}, or a plain Unix time. Undefined when malformed. */
export function parseChatCursor(before: string | number): { time: number; seen: string[] } | undefined {
  const m = /^(\d+)(?::([\w-]+(?:,[\w-]+)*))?$/.exec(String(before));
  if (!m) return undefined;
  const time = Number(m[1]);
  if (!Number.isSafeInteger(time) || time <= 0) return undefined;
  return { time, seen: m[2] ? m[2].split(',') : [] };
}

/** What a private chat's status means for sending. `refuse` = BGA will not let you talk. */
export function privateStatusNote(status: string | undefined): { refuse?: string; warning?: string; note?: string } {
  switch (status) {
    case 'underage':
      return { refuse: 'Board Game Arena does not let you chat with this player.' };
    case 'admin':
      return { refuse: 'This is a Board Game Arena staff account: use the site\'s contact page instead of chat.' };
    case 'newchat':
      return {
        warning:
          'You have no conversation with this player yet. Board Game Arena warns that unsolicited messages may get ' +
          'you blocked and affect your reputation.',
      };
    case 'newchattoconfirm':
      return { note: 'This player wrote to you first and you have not accepted the chat on the site yet.' };
    default:
      return {};
  }
}

const sendAnnotations = (title: string) =>
  // A sent message cannot be taken back, but it adds to a conversation rather than destroying anything.
  toolAnnotations({ title, readOnly: false, destructive: false, idempotent: false, openWorld: true });

export function registerChatTools(server: McpServer, client: BgaClient): void {
  server.registerTool(
    'bga_get_chat',
    {
      title: 'Read chat messages',
      description: untrustedDescription(
        'Read Board Game Arena chat: a table\'s chat (table_id) or your private chat with one player (player_id) — ' +
          'give exactly one. Messages come oldest first, each with its time, author (name, id, and whether it was you) ' +
          'and text. Without `before` it reads the latest messages; pass the answer\'s `older_before` to page further ' +
          'back. A private chat also says whether BGA lets you write to that player. Reply with bga_send_chat. Read-only.',
      ),
      annotations: readAnnotations('Read chat messages'),
      _meta: bgaMeta('lookup', { aliases: ['read chat', 'table chat', 'messages', 'what did they say', 'private messages'] }),
      inputSchema: z.object({
        table_id: tableIdOpt.optional(),
        player_id: playerIdArg.optional(),
        before: z
          .union([z.number().int().positive(), z.string().min(1)])
          .optional()
          .describe('An earlier answer\'s older_before, to read older messages (or a Unix time in seconds).'),
        limit: z.coerce.number().int().min(1).max(100).optional().describe('Most messages returned, newest kept (default 30).'),
      }),
    },
    async ({ table_id, player_id, before, limit }) => {
      const c = channelOf({ table_id, player_id });
      const cursor = before === undefined ? undefined : parseChatCursor(before);
      if (before !== undefined && !cursor) {
        throw new McpToolError('`before` must be an earlier answer\'s older_before (or a Unix time in seconds).', {});
      }
      // With the ids of the boundary second, ask for one second later and drop what was shown.
      const bgaBefore = cursor && (cursor.seen.length > 0 ? cursor.time + 1 : cursor.time);
      // Not all=true: BGA refuses it to players ("Access restricted", live 2026-12-11).
      const query: Record<string, QueryValue> = {
        type: historyType(c),
        id: c.id,
        ...(bgaBefore !== undefined ? { before: bgaBefore } : {}),
      };
      const [data, me] = await Promise.all([client.bgaGet<Rec>(CHAT_PATHS.history, query), client.userId()]);
      const seen = new Set(cursor?.seen ?? []);
      const all = parseChatHistory(data, me).filter(
        (m) =>
          cursor === undefined ||
          m.time_unix === undefined ||
          m.time_unix < cursor.time ||
          (m.time_unix === cursor.time && !(m.id !== undefined && seen.has(m.id))),
      );
      const max = limit ?? 30;
      const messages = all.slice(-max);
      const status = str(asRec(data).status);
      const s = c.kind === 'player' ? privateStatusNote(status) : {};
      const older = chatCursor(messages);
      return bgaResult({
        chat: c.kind,
        ...(c.kind === 'table' ? { table_id: c.id } : { player_id: c.id }),
        count: messages.length,
        ...(all.length > messages.length ? { more_in_this_page: all.length - messages.length } : {}),
        messages,
        ...(older !== undefined ? { older_before: older } : {}),
        ...(c.kind === 'player' && status ? { chat_status: status } : {}),
        ...(s.refuse ? { cannot_write: s.refuse } : {}),
        ...(s.warning ? { warning: s.warning } : {}),
        ...(s.note ? { chat_note: s.note } : {}),
        next: s.refuse
          ? 'Board Game Arena does not let you write here.'
          : `Reply with bga_send_chat {"${c.kind === 'table' ? 'table_id' : 'player_id'}": ${c.id}, "message": "…"}.`,
      });
    },
  );

  server.registerTool(
    'bga_send_chat',
    {
      title: 'Send a chat message',
      description:
        'Send a chat message on Board Game Arena: at a table (table_id: everyone at the table sees it) or privately ' +
        `to one player (player_id) — give exactly one. One line of plain text, at most ${MAX_MESSAGE} characters; ` +
        'line breaks become spaces. The preview shows exactly what will be sent and where, whether the table is ' +
        'ranked, and for a private chat whether BGA lets you write to that player (an unsolicited message can get ' +
        'you blocked). Send only what the user asked to say. Never use chat to pass game advice to someone ' +
        `playing a ranked game. ${RANKED_WARNING} ${GATE}`,
      annotations: sendAnnotations('Send a chat message'),
      _meta: bgaMeta('change', { aliases: ['send chat', 'say at table', 'message player', 'reply in chat', 'chat'] }),
      inputSchema: z.object({
        table_id: tableIdOpt.optional(),
        player_id: playerIdArg.optional(),
        message: z.string().min(1).max(MAX_MESSAGE).describe('The message, as plain text (one line).'),
        confirmToken: confirmTokenParam,
      }),
    },
    async ({ table_id, player_id, message, confirmToken }, ctx) => {
      const c = channelOf({ table_id, player_id });
      // BGA's input strips line breaks before sending; do the same so the preview shows what goes out.
      const msg = message.replace(/[\r\n]+/g, ' ').trim();
      if (!msg) throw new McpToolError('The message is empty.', {});
      const me = await client.userId();
      if (c.kind === 'player' && c.id === me) throw new McpToolError('That player id is your own account.', {});

      let target: Rec;
      let extra: Rec = {};
      if (c.kind === 'table') {
        target = { table: safeTableView(await getTableRecord(client, Number(c.id)), me) };
      } else {
        // The chat's status says whether BGA will take the message; a failed read leaves it unknown.
        let status: string | undefined;
        try {
          status = str(asRec(await client.bgaGet<Rec>(CHAT_PATHS.history, { type: 'privatechat', id: c.id })).status);
        } catch {
          status = undefined;
        }
        const s = privateStatusNote(status);
        if (s.refuse) throw new McpToolError(s.refuse, {});
        target = { player_id: c.id, chat_status: status ?? 'unknown' };
        extra = { ...(s.warning ? { warning: s.warning } : {}), ...(s.note ? { chat_note: s.note } : {}) };
      }

      const path = c.kind === 'table' ? CHAT_PATHS.table : CHAT_PATHS.player;
      const form: Record<string, QueryValue> = c.kind === 'table' ? { table: c.id, msg } : { to: c.id, msg };
      const where = c.kind === 'table' ? `table ${c.id}'s chat` : `player ${c.id} (private)`;
      const gate = await confirmWrite(ctx, {
        tool: 'bga_send_chat',
        action: `bga.chat.${c.kind}`,
        summary: `Send "${msg}" to ${where}`,
        account: `user ${me}`,
        target: `${c.kind} ${c.id}`,
        revision: null,
        request: { method: 'POST', path: `/${path}`, query: form },
        preview: {
          to: c.kind === 'table' ? 'everyone at the table' : 'one player, privately',
          ...target,
          message: msg,
          ...extra,
          // The table send was seen to succeed live (2026-12-11); the private send not yet.
          ...(c.kind === 'player' ? { caveat: CHAT_CAVEAT } : {}),
        },
        args: { table_id, player_id, message },
        confirmToken,
      });
      if (gate) return gate;

      const check = `bga_get_chat {"${c.kind === 'table' ? 'table_id' : 'player_id'}": ${c.id}}`;
      const sent = await writeOrUnknown(
        () => client.bgaPostAction<unknown>(path, form),
        (err) =>
          minifiedResult({
            status: 'unknown',
            chat: c.kind,
            warning:
              `Board Game Arena did not confirm the message (${unknownOutcomeReason(err)}), so it may already have been ` +
              `sent. Check with ${check} before sending it again; do not resend blindly.`,
          }),
      );
      if (!sent.ok) return sent.result;
      return minifiedResult({
        status: 'sent',
        chat: c.kind,
        ...(c.kind === 'table' ? { table_id: c.id } : { player_id: c.id }),
        message: msg,
        ...scalarAnswer(sent.value),
        next: `${check} shows the conversation.`,
      });
    },
  );
}
