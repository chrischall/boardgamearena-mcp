// Tables, game state and history — the reads every game tool builds on.
//
// Wire facts (docs/BGA-API.md "Reads", verified live 2026-12-01):
// - my tables: GET /tablemanager/tablemanager/tableinfos.html?playersfilter=<me>&status=play
//   → data.tables (map keyed by table id; PHP `[]` when empty) + data.tableorder.
//   Omitting `status` makes BGA time out.
// - one table: GET /table/table/tableinfos.html?id=<id> → data = the table record.
// - state: GET /<gameserver>/<game>/<game>/gamedatas.html?table=<id> → data.data =
//   gamedatas. `gamestate.name` is null there; map `gamestate.id` through `gamestates`.
// - history: GET /<gameserver>/<game>/<game>/notificationHistory.html?table=<id>
//   &from=0&privateinc=1&history=1 → data.data[] = {move_id, time, data:[{type, log, args}]}.
//
// Only the fields docs/BGA-API.md lists are read by name; everything else passes
// through untouched (the `full` views, and Can't Stop's game fields in
// `game_data`).

import { BgaApiError, ORIGIN, phpAssoc, type BgaClient } from './client.js';
import { outline } from './game-data.js';

type Rec = Record<string, unknown>;

const asRec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const str = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : undefined;

/** `unranked` on a table record: `"0"` = ranked. Anything else unrecognised stays undefined. */
export function isRanked(rec: Rec): boolean | undefined {
  // Game option 201 is "Game mode": 0 Normal, 1 Friendly (no rating), 2 Arena.
  // Live 2026-12-01: a Friendly-mode hot-seat table still had `unranked: "0"`,
  // so the option wins when present and the `unranked` field is the fallback.
  // The table list sends it flat ("1"); the single-table read as {name, value}.
  const raw = asRec(rec.options)['201'];
  const mode = str(raw && typeof raw === 'object' ? asRec(raw).value : raw);
  if (mode === '1') return false;
  const u = str(rec.unranked);
  if (u === '0') return true;
  if (u === undefined) return undefined;
  return false;
}

/** The players of a table record, in seat order, with `me` on the signed-in user. */
function tablePlayers(rec: Rec, me: string | undefined): Rec[] {
  return Object.entries(phpAssoc(rec.players))
    .map(([id, p]) => {
      const pr = asRec(p);
      return {
        id,
        ...(str(pr.fullname) !== undefined ? { name: str(pr.fullname) } : {}),
        ...(str(pr.table_order) !== undefined ? { table_order: str(pr.table_order) } : {}),
        ...(me !== undefined && id === me ? { me: true } : {}),
      };
    })
    .sort((a, b) => Number(a.table_order ?? 0) - Number(b.table_order ?? 0));
}

/** The game page a person opens for this table, when the record says where it is served. */
export function tableUrl(rec: Rec): string | undefined {
  const gs = str(rec.gameserver);
  const game = str(rec.game_name);
  const id = str(rec.id);
  if (!gs || !game || !id || !SAFE_SEGMENT.test(gs) || !SAFE_SEGMENT.test(game)) return undefined;
  return `${ORIGIN}/${gs}/${game}?table=${id}`;
}

/** The compact projection of a table record. */
export function projectTable(rec: Rec, me: string | undefined): Rec {
  const result = asRec(rec.result);
  const ranked = isRanked(rec);
  const url = tableUrl(rec);
  return {
    id: str(rec.id),
    game: str(rec.game_name),
    game_id: str(rec.game_id),
    status: str(rec.status),
    gameserver: str(rec.gameserver),
    ...(ranked !== undefined ? { ranked } : {}),
    max_player: str(rec.max_player),
    players: tablePlayers(rec, me),
    progression: str(rec.progression),
    ...(str(result.endgame_reason) !== undefined ? { endgame_reason: str(result.endgame_reason) } : {}),
    ...(url ? { url } : {}),
  };
}

/** The tables of one `tableinfos.html` answer, in BGA's order. */
function orderedTables(raw: unknown): Rec[] {
  const data = asRec(raw);
  const byId = phpAssoc(data.tables);
  const order = Array.isArray(data.tableorder) ? data.tableorder.map((x) => String(x)) : [];
  const ids = [...order.filter((id) => id in byId), ...Object.keys(byId).filter((id) => !order.includes(id))];
  return ids.map((id) => ({ id, ...asRec(byId[id]) }));
}

export interface MyTables {
  me: string;
  /** In play first (BGA's order), then, with `includeOpen`, the open ones not already listed. */
  tables: Rec[];
  /** Ids of the tables that came only from the open-table read (not started). */
  openIds: Set<string>;
  /** Set when `includeOpen` was asked and the open-table read failed. */
  openError?: string;
}

/**
 * The signed-in user's tables in play (`status=play`), in BGA's order. With `includeOpen`, also
 * `status=open` for the same player: whether `status=play` already returns a table that has not
 * started is unverified, so an unconfirmed create is checked with both. A failed open read leaves
 * the tables in play and says so in `openError`.
 */
export async function listMyTables(client: BgaClient, opts: { includeOpen?: boolean } = {}): Promise<MyTables> {
  const me = await client.userId();
  const path = 'tablemanager/tablemanager/tableinfos.html';
  const [play, open] = await Promise.all([
    client.bgaGet(path, { playersfilter: me, status: 'play' }),
    opts.includeOpen
      ? client.bgaGet(path, { playersfilter: me, status: 'open' }).then(
          (v) => ({ ok: true as const, v }),
          (e: unknown) => ({ ok: false as const, e }),
        )
      : undefined,
  ]);
  const tables = orderedTables(play);
  const openIds = new Set<string>();
  if (open?.ok) {
    const seen = new Set(tables.map((t) => String(t.id)));
    for (const t of orderedTables(open.v)) {
      if (seen.has(String(t.id))) continue;
      seen.add(String(t.id));
      openIds.add(String(t.id));
      tables.push(t);
    }
  }
  return {
    me,
    tables,
    openIds,
    ...(open && !open.ok ? { openError: open.e instanceof Error ? open.e.message : String(open.e) } : {}),
  };
}

/** One table record. */
export async function getTableRecord(client: BgaClient, tableId: number | string): Promise<Rec> {
  return asRec(await client.bgaGet('table/table/tableinfos.html', { id: String(tableId) }));
}

/** A path segment BGA serves a game under: a server number or a game's short name. */
const SAFE_SEGMENT = /^[A-Za-z0-9_]+$/;

export interface GameRef {
  tableId: string;
  gameserver: string;
  game: string;
}

/** Where a table's game is served, from its record. Throws when it cannot be reached yet. */
export function gameRefOf(rec: Rec, tableId: number | string): GameRef {
  const gameserver = str(rec.gameserver);
  const game = str(rec.game_name);
  const status = str(rec.status);
  if (!gameserver || !game) {
    throw new BgaApiError(
      `Table ${tableId} has no game server yet (status ${status ?? 'unknown'}); a table still in setup has no game state.`,
    );
  }
  if (status === 'archive') {
    throw new BgaApiError(
      `Table ${tableId} has finished (status archive): BGA serves no live game state or history for it. ` +
        'Use bga_get_table for the result and end reason.',
    );
  }
  if (!SAFE_SEGMENT.test(gameserver)) throw new BgaApiError(`Table ${tableId} names an unexpected gameserver ${JSON.stringify(gameserver)}.`);
  if (!SAFE_SEGMENT.test(game)) throw new BgaApiError(`Table ${tableId} names an unexpected game ${JSON.stringify(game)}.`);
  return { tableId: String(tableId), gameserver, game };
}

const gamePath = (ref: GameRef, endpoint: string) => `${ref.gameserver}/${ref.game}/${ref.game}/${endpoint}.html`;

/** A table's gamedatas (`data.data` of the gamedatas answer). */
export async function getGamedatas(client: BgaClient, ref: GameRef, testuser?: string): Promise<Rec> {
  // `testuser` reads the table as one of the user's hot-seat seats: its private data (a hand) is only in that view.
  const query = testuser !== undefined ? { table: ref.tableId, testuser } : { table: ref.tableId };
  const data = asRec(await client.bgaGet(gamePath(ref, 'gamedatas'), query));
  return asRec(data.data);
}

/** A table's notification history (`data.data` of the history answer). */
export async function getHistoryMoves(client: BgaClient, ref: GameRef, from = 0): Promise<unknown[]> {
  const data = asRec(
    await client.bgaGet(gamePath(ref, 'notificationHistory'), { table: ref.tableId, from, privateinc: 1, history: 1 }),
  );
  return Array.isArray(data.data) ? data.data : [];
}

/** The current state's definition from `gamestates`. */
function stateDef(gd: Rec): Rec {
  const id = str(asRec(gd.gamestate).id);
  return id !== undefined ? asRec(phpAssoc(gd.gamestates)[id]) : {};
}

/** The current state's name: `gamestates[gamestate.id].name`, else `gamestate.name`. */
export function stateName(gd: Rec): string | undefined {
  return str(stateDef(gd).name) ?? str(asRec(gd.gamestate).name);
}

/** Table statuses of a game in play: realtime `play`, and turn-based `asyncplay` (live 2026-12-02). */
const IN_PLAY = new Set(['play', 'asyncplay']);

/** Whether a table status is a game in play (not before the start, not finished). */
export function isInPlay(status: string | undefined): boolean {
  return status !== undefined && IN_PLAY.has(status);
}

/** Whose move it is: mine, someone else's, several players' at once, or unknown. */
export type Turn = 'yours' | 'waiting' | 'everyone' | 'unknown';

export interface TurnInfo {
  turn: Turn;
  state_name?: string;
  state_type?: string;
  active_player?: string;
  active_player_name?: string;
}

/** The player names in gamedatas, by id. */
function playerNames(gd: Rec): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, p] of Object.entries(phpAssoc(gd.players))) {
    const name = str(asRec(p).name);
    if (name !== undefined) out[id] = name;
  }
  return out;
}

/** Read whose turn it is off gamedatas. */
export function turnOf(gd: Rec, me: string | undefined): TurnInfo {
  const gs = asRec(gd.gamestate);
  const def = stateDef(gd);
  const name = stateName(gd);
  const type = str(def.type);
  const active = str(gs.active_player);
  const activeName = active !== undefined ? playerNames(gd)[active] : undefined;
  const base = {
    ...(name !== undefined ? { state_name: name } : {}),
    ...(type !== undefined ? { state_type: type } : {}),
  };
  if (type === 'multipleactiveplayer') return { turn: 'everyone', ...base };
  if (active === undefined) return { turn: 'unknown', ...base };
  return {
    turn: me !== undefined && active === me ? 'yours' : 'waiting',
    ...base,
    active_player: active,
    ...(activeName !== undefined ? { active_player_name: activeName } : {}),
  };
}

/** A state's "your turn" prompt as text: `${you}` becomes "you" ("You" first), other `${…}` are left. */
function renderPrompt(t: string): string {
  const s = t.replace(/\$\{you\}/g, 'you').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Largest game_data (JSON chars) the brief state view returns whole, the same cap as bga_game_data:
 * past it, the view carries an outline and the model reads the part it needs by path.
 */
export const GAME_DATA_MAX_CHARS = 20_000;

/** The framework-level keys of gamedatas; everything else is the game's own. */
const FRAMEWORK_KEYS = new Set(['players', 'playerorder', 'gamestate', 'gamestates', 'notifications']);

/** The brief view of a table's game state. */
/**
 * The brief view of a table's game state. `seat` is the hot-seat seat the gamedatas were read as (its
 * private args), when one of the user's hot-seat seats is the one to act.
 */
export function summarizeState(gd: Rec, rec: Rec, me: string | undefined, seat?: string): Rec {
  const gs = asRec(gd.gamestate);
  const def = stateDef(gd);
  const turn = turnOf(gd, me);
  const ranked = isRanked(rec);
  // Where several players act at once, gamestate.multiactive says who still has to.
  const multi = turn.state_type === 'multipleactiveplayer' && Array.isArray(gs.multiactive) ? gs.multiactive.map(String) : undefined;
  const yours = multi
    ? multi.some((id) => id === me || id === seat)
    : seat !== undefined || (turn.turn === 'yours' ? true : turn.turn === 'waiting' ? false : null);
  const mine = str(def.descriptionmyturn);
  const prompt = yours === true && mine ? renderPrompt(mine) : undefined;
  const players = Object.entries(phpAssoc(gd.players)).map(([id, p]) => {
    const pr = asRec(p);
    return {
      id,
      name: pr.name,
      score: pr.score,
      color: pr.color,
      zombie: pr.zombie,
      eliminated: pr.eliminated,
      ...(me !== undefined && id === me ? { me: true } : {}),
    };
  });
  const gameData = Object.fromEntries(Object.entries(gd).filter(([k]) => !FRAMEWORK_KEYS.has(k)));
  const gameDataSize = JSON.stringify(gameData).length;
  const gameDataView =
    gameDataSize > GAME_DATA_MAX_CHARS
      ? {
          game_data_outline: outline(gameData, 2),
          game_data_note:
            `The game's own data is ${gameDataSize} chars, too big to return here: this is its outline (field ` +
            'names, sizes, the shape of one entry). Read a part with bga_game_data {table_id, path} (e.g. ' +
            '"cards.12"), or everything with view "full".',
        }
      : { game_data: gameData };
  const url = tableUrl(rec);
  return {
    table_id: str(rec.id),
    game: str(rec.game_name),
    ...(ranked !== undefined ? { ranked } : {}),
    ...(url ? { url } : {}),
    state: {
      id: gs.id,
      name: turn.state_name,
      ...(turn.state_type !== undefined ? { type: turn.state_type } : {}),
      ...(def.description !== undefined ? { description: def.description } : {}),
      ...(def.possibleactions !== undefined ? { possibleactions: def.possibleactions } : {}),
      ...(turn.active_player !== undefined ? { active_player: turn.active_player } : {}),
      ...(turn.active_player_name !== undefined ? { active_player_name: turn.active_player_name } : {}),
      ...(multi ? { still_to_act: multi } : {}),
      ...(prompt ? { prompt } : {}),
      args: gs.args,
    },
    your_turn: yours,
    ...(seat !== undefined ? { viewing_as: { player_id: seat, hotseat: true } } : {}),
    players,
    playerorder: gd.playerorder,
    move_nbr: asRec(gd.notifications).move_nbr,
    ...gameDataView,
  };
}

/**
 * A BGA log template rendered to plain text: `${key}` filled from `args`
 * (nested `{log, args}` values — BGA's i18n sub-templates — rendered in
 * turn), HTML tags stripped and entities for &, <, >, " decoded. A key with
 * no value stays visible as `${key}`.
 */
export function renderLog(log: unknown, args: unknown, depth = 0): string {
  if (typeof log !== 'string' || log === '') return '';
  const a = asRec(args);
  const filled = log.replace(/\$\{([A-Za-z0-9_]+)\}/g, (whole, key: string) => {
    const v = a[key];
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
    const sub = asRec(v);
    if (depth < 3 && typeof sub.log === 'string') return renderLog(sub.log, sub.args, depth + 1);
    return whole;
  });
  if (depth > 0) return filled;
  return filled
    .replace(/<[^>]*>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** BGA's unix-seconds `time` as ISO 8601, or the value as sent. */
function isoTime(t: unknown): unknown {
  const n = typeof t === 'string' && /^\d+$/.test(t) ? Number(t) : typeof t === 'number' ? t : undefined;
  return n !== undefined && Number.isFinite(n) ? new Date(n * 1000).toISOString() : t;
}

/** The compact view of one history move: its id, ISO time, and each event as text. */
export function projectMove(move: unknown): Rec {
  const m = asRec(move);
  const events = (Array.isArray(m.data) ? m.data : []).map((e) => {
    const ev = asRec(e);
    const args = asRec(ev.args);
    const text = renderLog(ev.log, ev.args);
    const out: Rec = { type: ev.type };
    if (text) out.text = text;
    if (ev.type === 'gameStateChange') {
      const state = args.name ?? args.id;
      if (state !== undefined && state !== null) out.state = state;
    }
    return out;
  });
  return { move_id: str(m.move_id), time: isoTime(m.time), events };
}
