# Board Game Arena XHR API: what this server relies on

Board Game Arena has no public API for players. The web client calls its own `*.html`
endpoints, which answer JSON. Every read below was verified live on 2026-12-01
through a signed-in tab. The Can't Stop captures are in `docs/recon/`. **Moves:** the
request format and Can't Stop's `actDiceChoice` / `actContinueChoice` were verified live
by a whole game; the other actions come from BGA's client code only
(see [Moves](#moves)). Paths are relative to
`https://boardgamearena.com/`.

## Transport

Two transports, chosen at startup (`src/transport-select.ts`):

- **Direct (default, `BGA_USERNAME` + `BGA_PASSWORD` set)**, `src/transport-direct.ts`.
  The process signs in itself, before its first request, the way BGA's own sign-in page
  does (read from its Svelte bundle, `sveltec/dist/main.js`, release 261130):
  1. `GET /account`. The apex 302s to a language host (`en.boardgamearena.com`), which
     the transport then uses for every request. Every page embeds a request token, even
     for an anonymous visitor (whose `user_id` is negative), and sets `PHPSESSID`.
     A page with a positive `user_id` means the cookies are already signed in, and no
     password is sent.
  2. `POST /account/auth/loginUserWithPassword.html`, form-encoded `username`,
     `password`, `remember_me` (`"true"`) and `request_token`, with
     `X-Request-Token: <token>`. The answer is `{status: 1, data: {success: true,
     user_id, username, …}}`, with the session cookies. On failure, `status` is still 1:
     `data.failed` is a wrong password (BGA allows 3), `data.wait_until` (unix seconds)
     is a lockout, and anything else carries `data.message`. A failure envelope with
     `code: 806` is a stale request token: re-read the page and post once more.
  Verified live 2026-12-02: a real account signed in this way, then read its session
  page and the table list over the direct session.
  3. There is no captcha and no second factor on this path (the only captcha in the
     bundle is for creating a Studio account). `/account/auth/getRequestToken.html`
     (`{bgapp: "bga"}`) also mints a token; the server reads it from the page instead.

  The signed-in cookies are saved (`BGA_SESSION_FILE`, default
  `$MCP_DATA_DIR` or `$HOME` + `/.boardgamearena-mcp/session.json`, 0600, bound to the
  username and password; `BGA_SESSION_CACHE=false` keeps them in memory), so a restart
  starts from the saved session instead of signing in. A wrong password or an unrecognised refusal is never
  retried in the same process; a lockout is held until `wait_until`. When a session page
  shows no signed-in user, the client signs in again once (`reauthenticate`) and
  re-reads it. Redirects are followed only within `*.boardgamearena.com` over https.
- **Bridge (fallback)**, `src/transport-fetchproxy.ts`. Every request goes through the
  fetchproxy bridge (ContextMint Bridge) and runs as a same-origin fetch in the user's
  signed-in tab. The pairing domain is `boardgamearena.com` only, and no cookie scopes
  are needed. The port comes from `BGA_WS_PORT`; unset, fetchproxy uses `FETCHPROXY_WS_PORT`, else 37149.

In both modes the game's public client code (`x.boardgamearena.net`) and the wiki
(`en.doc.boardgamearena.com`) are fetched directly by the process.

## Session: request token and user id

- Any signed-in HTML page embeds the request token in inline script:
  `requestToken: '<15 alnum chars>'`. The client matches it with
  `requestToken['"]?\s*:\s*['"]([A-Za-z0-9]+)['"]`. The server reads it from
  `gameinprogress`, which is small and always present.
- The same page carries the signed-in user id as `'user_id': '<digits>'`. It is
  also the `current_player_id` global.
- Every XHR sends `X-Request-Token: <token>` and `X-Requested-With: XMLHttpRequest`.
- **Signed out**: an anonymous visitor's page still carries a request token, with a
  negative `user_id`. So in both modes a page without a token, or without a positive
  `user_id`, counts as signed out (`BgaSessionError`); in direct mode the server signs
  in again once first.
- The token is read once per process (single-flight). The server re-reads it and
  retries exactly once after any of: HTTP 401/403, an HTML page where JSON was
  expected (BGA's sign-in page), or a stale-token failure envelope: `code` 806, or an
  `error` naming the request token (`/request.?token/i`). A game's own refusal that
  mentions tokens ("You do not have enough tokens to do this") is not retried.

## Envelope

- Success: `{"status": 1, "data": …}`.
- Failure: `{"status": "0", "error": "…", …}`. Treat any status other than 1 as an
  error and show `error`.
- PHP's `json_encode` sends an empty associative array as `[]`, and a map keyed
  exactly `0..n-1` as a list. So `data.tables` can be `[]` when you have no tables,
  and a Can't Stop column can be `["8"]`, meaning `{"0": "8"}`. The client
  normalises both (`phpAssoc`).

## Reads

| Purpose | Request | Answer |
|---|---|---|
| My tables | `GET tablemanager/tablemanager/tableinfos.html?playersfilter=<userId>&status=play` | `data.tables` (keyed by table id; may be `[]`) + `data.tableorder` |
| My tables not started | the same with `status=open` (`bga_list_tables {include_open: true}` sends both and merges them by id) | as above. Whether `status=play` already returns a table still open is not checked live; the open read is the safe check after an unconfirmed create |
| My account | `GET account/account/getInfo.html` | `data` = the account: `id, fullname, is_premium ("1"/"0"), is_beginner, karma, played, game_access_list` (keyed by game id; `[]` when empty) — plus personal fields (email, birthdate, city, gender, age…) that `bga_whoami` never returns. Verified live 2026-12-02 |
| One table | `GET table/table/tableinfos.html?id=<tableId>` | `data` = the table record, plus `result.endgame_reason` once archived (e.g. `didntstart_players_left`) |
| Game state | `GET <gameserver>/<game>/<game>/gamedatas.html?table=<tableId>` | `data.data` = gamedatas |
| History | `GET <gameserver>/<game>/<game>/notificationHistory.html?table=<id>&from=0&privateinc=1&history=1` | `data.data[]` = `{move_id, time, data: [{type, log, args}]}` |

- **Always pass `status`** when listing tables. Without it the server times out.
- **Table record** fields used: `id, game_name, game_id, status ("setup" | "play" |
  "archive" …), gameserver, unranked ("0" = ranked), max_player,
  players{id: {fullname, table_order}}, options, progression`. Whose turn it is
  isn't in the record; read it from the game state.
- **Game page**: `https://boardgamearena.com/<gameserver>/<game_name>?table=<id>`. On
  the wrong game server it is an error page, so the server takes `gameserver` from
  the table record before any game URL.
- **Gamedatas**: `players{id: {player_id, score, color, name, zombie, eliminated}}`,
  `playerorder`, `gamestate{id, name?, active_player, args}`,
  `gamestates{id: {name, type, possibleactions, transitions}}`,
  `notifications{last_packet_id, move_nbr}`, plus the game's own fields.
  `gamestate.name` is null, so map `gamestate.id` through `gamestates` to get the
  name. A `multipleactiveplayer` state type means several players act at once.
- **History**: `log` is a template with `${arg}` placeholders filled from `args`.
  `time` is in Unix seconds (UTC).

## Tables: find, create, join, start, leave

From BGA's own site code (the svelte main bundle and `ly_metasite.js`, read
2026-12-02). Each is an `ajaxcall`, which sends a GET with the token headers unless
told to POST, like a game action. Tools: `bga_find_tables`, `bga_create_table`,
`bga_join_table`, `bga_start_table`, `bga_accept_game_start`, `bga_leave_table`.

**Verified live 2026-12-02** (the owner's account, Friendly Can't Stop tables, two
hot-seat games played to the end): find, create (all four steps), open, start and
leave; and join, at a stranger's open realtime 6 nimmt! table (seated, then left before
it started). Accept was only seen **refused** (no start pending), so its preview keeps
`TABLE_CAVEAT`.

| Purpose | Request | Answer |
|---|---|---|
| Premium games | the game's `premium` in `game_list`; BGA's lobby creates its table only when the account is premium OR the game is a key of `game_access_list` | the create preview warns only when that rule says no |
| Game ids | every page embeds `"game_list":[{id, name, display_name_en, premium, …}]` (1472 games) | the id `createnew` wants |
| Open tables of a game | `GET tablemanager/tablemanager/tableinfos.html?status=open&games=<gameId>` | as "My tables"; statuses `open`, `asyncopen`, `tournamentopen` |
| Create | `GET table/table/createnew.html?game=<gameId>&gamemode=realtime\|async&forceManual=true&is_meeting=false` | `data.table` = the new table id |
| Speed | `GET table/table/changeoption.html?table=<id>&id=200&value=<v>` | `"ok"` |
| Game mode | `GET table/table/changeoption.html?table=<id>&id=201&value=<0 Normal \| 1 Friendly>` | `"ok"` |
| Hot-seat player | `GET table/table/invitePlayer.html?table=<id>&player=-1&hotseat=<name>` (name ≤ 16 chars) | |
| Open to others | `GET table/table/openTableNow.html?table=<id>` (a new table is not joinable until opened) | `"ok"`; status `open` |
| Join | `GET table/table/joingame.html?table=<id>` | `"ok"`, you are in `players`. Refused: "You already play at this table"; outside the level filter "Your category: Average players. This table is restricted to: Strong players, Experts, Masters" |
| Start | `GET table/table/startgame.html?table=<id>&autostart=true` | `"ok"`; status `play`. One seat: refused "Invalid player number for this game: 1" |
| Accept a realtime start | `GET table/table/acceptGameStart.html?table=<id>` | with no start pending: a BGA service error |
| Leave | `GET table/table/quitgame.html?table=<id>&neutralized=true` | `"ok"` (even at a table you do not sit at: the tool reads the seats back); a table you alone sat at goes to `archive` |

- **Realtime or turn-based is option 200, not `gamemode`.** A `gamemode=realtime`
  table came out `asyncinit` (turn-based). Option 200 values (Can't Stop's list):
  0 / 1 / 2 realtime fast / normal / slow, 5 fixed time limit, 9 "No time limit •
  with friends only", 10 and up turn-based (10 = 24 moves a day … 15 = 2 a day, the
  lobby's turn-based default). `bga_create_table` sets 200 (1 or 15), THEN 201:
  changing 200 reset 201 to 0 (Normal), and setting 201 = 1 on a realtime table moved
  200 to 9. So a Friendly realtime table is friends-only on BGA.
- Statuses: realtime `init` → `open` → `play`; turn-based `asyncinit` → `asyncopen` →
  `asyncplay`; then `finished` / `archive`. A turn-based table whose seats are all
  filled (e.g. by a hot-seat player) starts by itself (`asyncplay`) with no start call;
  a realtime one waits for `startgame`. `bga_wait_for_turn` treats `play` and
  `asyncplay` as in play (`isInPlay`, src/tables.ts); before the start (`init`, `open`,
  `asyncinit`, `asyncopen`, `setup`, `tournamentopen`) it keeps waiting and times out with
  `started: false`; any other status (`finished`, `archive` …) is the game over. It reads
  the table record on the first poll, then gamedatas only, and the record again at the
  `gameEnd` state, after a failed gamedatas read, and on every poll before the start.
- **Who a table admits** is on the lobby record: `level_filter` `{log: "${up} and
  above", args: {up: "Strong players"}}` (`log: ""` = anyone), `reputation_filter` as
  an HTML snippet (`☯ &ge; 85%`), `filter_group_name` for a group-only table.
  `bga_find_tables` and the join preview show them as `restrictions`.
- Tournament tables (`tournamentopen`) are seated by their tournament, so
  `bga_find_tables` leaves them out.
- **Checking what create made.** `bga_create_table` reads the new table back and
  compares its game mode (`isRanked`) and its speed class (option 200 below 10 =
  realtime, 10 and up = turn-based) with the request. A difference is `status:
  "partial"` with a warning that points at `bga_leave_table`. 200 = 9 on a Friendly
  realtime table is still realtime, so it is not a difference.
- **Previews carry no other player's text.** The join / start / accept / leave
  previews and the create result show ids, seat counts, the ranked flag, status, speed
  and restriction kinds (`group only`, without the group's name), never player names.
  BGA's answer comes back as `bga_answer` only when it is a string, number or boolean.
  `bga_find_tables` returns names inside the untrusted envelope.
- The game catalogue (`game_list`) is parsed once and kept for an hour; the account is
  read only for a premium game's create preview.
- The lobby also knows `expressStart`, `changeWantedPlayers {minp, maxp}`,
  `fireplayer {player}` and `invitePlayer {player: <id>}` for a real player; the
  server does not send them.

## Chat: read and send

From BGA's own site code (`ly_metasite.js` and the svelte main bundle, release
261210-1047, read 2026-12-11). Tools: `bga_get_chat`, `bga_send_chat`.

**Verified live 2026-12-11** (the owner's account, a friendly hot-seat Pickomino table
that was never opened): `say.html` answered `"ok"` and the message read back from
`chatHistory.html` (`type=table`, with and without `before`). **The private send is not
yet seen to succeed live**: its preview carries a caveat until it has. `all=true`, which
BGA's table log and report views add, was refused live: `Access restricted`.

| What | Request | Answer |
|---|---|---|
| Table chat history | `GET table/table/chatHistory.html?type=table&id=<table>` (the latest messages), or `…&before=<unix s>` for older pages | `data` = `{type, id, history: [{id, player_id, player_name, type: "chat", time, is_new, text}]}`; `text` is HTML, `time` Unix seconds as a string. Verified live 2026-12-11 |
| Private chat history | `GET table/table/chatHistory.html?type=privatechat&id=<player id>[&before=<unix s>]` | as above; `status` `underage` (BGA forbids the chat), `admin` (staff: use the contact page), `newchat` (no conversation yet), `newchattoconfirm` (they wrote first, not accepted) |
| Say at a table | `POST table/table/say.html`, form `{table, msg}` | envelope |
| Say to a player | `POST table/table/say_private.html`, form `{to, msg}` | envelope |

- Paging: `before` is a whole Unix second, and whether BGA treats it as strict (`<`) or
  inclusive (`<=`) has not been checked. With a bare time, the other messages of the
  boundary second would be skipped (strict) or repeated (inclusive). So `bga_get_chat`
  returns `older_before` as `<unix s>:<id>,<id>…`, the ids being the messages it already
  showed from that second. The next read sends `before=<unix s + 1>` and drops anything
  newer than that second and the listed ids, which is correct either way.
- The chat input (`sendMessage`) sends `baseparams` plus `msg` with `ajaxcall(…, "post")`:
  a form body (`application/x-www-form-urlencoded`) with the usual token headers, sent by
  `BgaClient.bgaPostAction`. It strips line breaks first; the tool does the same.
- On a game page whose chat lives on the game server (`gameui.chat_on_gs_side`), BGA's
  client posts the same form to `/<game>/<game>/say.html` too, and its first post then
  carries `no_notif=1`. The lobby's table chat window posts to `table/table/say.html`
  alone, which is what the tool sends.
- Group chat (`group/group/say.html`, history `type=group`) and the site-wide chat
  (`chat/chat/say.html`) exist; the tools do not send to them.
- Before a first private message BGA shows "Unsolicited messages may lead to be blocked
  and affect your reputation": the send preview reads the chat's `status` and says so.

## Learning any game

- **Rules and settings.** `GET /gamelist/gamelist/gameDetails.html?game=<name>` answers
  `{status: 1, results}` (not `data`): `game_name`, `players`, `suggest_player_number`,
  `tie_breaker_description`, `metadata` (a list of `{type, value}`: `description` is a
  list of `{text}`; `complexity`, `strategy`, `luck`, `diplomacy` are 1-5), `options`
  (the full catalogue) and `links` (`{type: rules|video|link, lang, label, url, thumb,
  format}`; `thumb` = player likes). The table record's `options` carry the chosen
  `value` and `values` (with `description`); an option whose `displaycondition`
  (`{type: otheroption|otheroptionisnot, id, value}`) fails is hidden on the table page.
- **BGA wiki** (public, no session): `https://en.doc.boardgamearena.com/api.php?action=parse
  &format=json&formatversion=2&redirects=1&prop=wikitext&page=<title>` with
  `Gamehelp<game>` (the rules summary the game panel shows) or `Tips <game>` (strategy;
  only some games). A missing page answers 200 with `{error: {code: "missingtitle"}}`.
  When a wiki read fails (unreachable, HTTP 5xx), `bga_game_rules` still returns the
  gameDetails fields with `rules_unavailable` / `tips_unavailable` (the reason) and does
  not cache that answer. Wikitext is player-written: `src/wiki.ts` parses headings by
  counting `=` and keeps its inline regexes linear, so a crafted line cannot stall it.
- **Client code** (public): the game page `/<gameserver>/<game>?table=<id>` names
  `themereleases/current/games/<game>/<version>/`; the code is `<game>.js` or, for
  ES-module games, `modules/js/Game.js`. The version and file list are remembered per
  table for 5 minutes (the page is large), the code per game version. Games send actions through `ajaxcall` on
  `"<action>.html"`, `bgaPerformAction`, or `this.bga.actions.performAction` (the newer
  framework call; it is `ajaxcall` underneath, same wire format). List values are often
  `JSON.stringify`-ed (sent as one JSON string). `bga_game_actions` finds the calls by
  the names in `gamestates[*].possibleactions`, and follows a wrapper method to its
  callers, where the values are built.

## Games

| Game | `game_name` | Game id | State captured live |
|---|---|---|---|
| Can't Stop | `cantstop` | 11 | yes (`docs/recon/`) |
| Downforce | `downforce` | 1195 | yes (fields below) |
| Pickomino | `pickomino` | 2437 | yes (`docs/recon/pickomino-ops.json`) |
| 6 nimmt! | `sechsnimmt` | 1008 | yes (fields below) |

Game client bundles:
`https://x.boardgamearena.net/data/themereleases/current/games/<game>/<version>/<game>.js`.

### Can't Stop

- **States**: `diceChoice` (id 5, args `{dice: [4 ints], possibleMoves: [3 pairings]}`),
  `continueChoice` (3), `failConfirm` (8). The game's own states are `diceRoll` 10,
  `saveProgress` 4, `endTurn` 7, `nextPlayer` 2 and `gameEnd` 99.
- `possibleMoves[i]` = `{"0": {move: bool, dice: [a, b]}, "1": {move: bool, dice: [c, d]}, both: bool}`.
  The column is the sum of a pair. With `both: true` there is one option ("progress
  on X and Y"), sent as side 0. Otherwise each side with `move: true` is its own
  option. If no option has a move, the roll is a bust (`failConfirm`).
- `columns` = `{column: {playerId | "0": height}}`. Key `"0"` holds this turn's
  neutral climbers. **Height counts DOWN** toward the top: steps climbed =
  length − height, and height 0 means the column is won. Column lengths are
  2:3, 3:5, 4:7, 5:9, 6:11, 7:13, 8:11, 9:9, 10:7, 11:5, 12:3. In the captured
  history, the first step on column 6 is height 10, on column 7 it is 12, and on
  column 8 it is 10.
- `required_column_count` (3) is the number of columns needed to win.

### Pickomino

Verified live 2026-12-01 (`docs/recon/pickomino-ops.json`, anonymised). Gamedatas hold
no board: `op` is an operation log, `{op_id: {op_id, op_op, op_args, op_player}}`, that
the client replays. Every `op_args` starts with `0,`. The formats are documented in
`src/games/pickomino-state.ts`, which rebuilds the position: `PLAYER`, `START`
(a seat's turn), `DADI` (a roll), `PRESI` (dice kept), `SHOW` (a tile moves: onto a stack
from the grill or from another seat, or back to the grill on a bust), `HIDELAST` (the
highest grill tile turned over on a bust), `FAILED` (a bust; the server ends the turn
itself) and `NUMTESS` (stack sizes). States: `playerTurn` 2 (`RollDice`), `getdietile` 3,
`diceortile` 5, `onlytile` 6.

### Downforce

Captured live on a two-seat hot-seat race (2026-12-01). The tools pass ids through raw;
`gamedatas` holds:

- `hand`: `{<card id>: {id, type, type_arg, location, location_arg}}` (your own cards;
  a hot seat's with `testuser`).
- `speed_cards`: keyed by **`type_arg`** → `[[spaces, colour], …]`; a colour can be
  `Joker`. A speed card is named by its `type_arg` in every action (`card`, `card_id`):
  the card id is refused with "This card is not in your hand".
- `cars`: `{<colour>: {car_color, car_owner, car_location}}`; `players[id].cars` is a
  comma list of the colours a player won at auction.
- `race_payouts`, `bet_payouts`, `powers_details`, `board_*` (board geometry),
  `current_section`, `discard_pile`.

States (gamestate id → name, args):

| id | name | args |
|---|---|---|
| 2 | `auctionTurn` (multi-active) | `color` up for auction, `auction_turn` (`1/6`), `players_that_must_bid`, `players_that_cant_bid` |
| 11 | `playerTurn` | none: play a speed card |
| 12 | `moveCar` | `color`, `speed`, `paths` (lists of spaces; the destination is a path's last space), `can_pass`, `power` |
| 13 | `chooseJokerColor` | a list of colours |
| 14 | `betTurn` (multi-active) | `bet` (1–3), `colors` |
| 15 / 16 / 3 | `chooseColorToRemove` / `chooseMovementsOrder` / `prepareRace` | not reached live |

A bid that does not use a card of the auctioned colour is refused while you hold one
("You may not play this card because you have a card with the correct color on it").

### 6 nimmt!

Captured live on a two-seat hot-seat table (2026-12-01):

- `table`: the four rows, `{<row 1-4>: [card…]}`; order a row by `location_arg`.
- `hand`: the viewer's cards, `{<card id>: {id, type: "beef", type_arg}}`. `type_arg` is the
  card's number (1-104). The hand is private: a hot-seat seat's is only in the read made with
  `testuser=<seat>`.
- `players[id].score`: starts at 66 and counts down by the bullheads taken.
- `professional`: `"1"` is the standard game; above 1 a card may also go on a row's left end
  (state `rowSelect`). Also `card_variant`, `draft` (the "logic" variant), `current_round`.

States: `cardSelect` 3 (multiple active: `actCardSelect`), `takeRow` 5 (`actTakeRow`, your
card is below every row), `rowSelect` 8 (professional variant: `actRowSelect`,
`args.possibleMoves[].row_id`), `draftCard` 10 (`actDraftCard {card_id}`, logic variant).

## Moves

The shape comes from BGA's framework client (`ly_studio.js`) and each game's bundle:

```
GET <gameserver>/<game>/<game>/<action>.html?<args>&lock=<uuid v4>&table=<tableId>&noerrortracking=true
```

This uses the same token headers as the reads. Booleans are sent as `true` / `false`.
An array argument is repeated as `key[]=…`. A fresh `lock` (uuid v4) goes with every
send, as BGA's client does. A hot-seat seat's move adds `testuser=<seat id>` (BGA's
hot-seat view loads each seat with it, and its client then adds it to every call).

**Verified live 2026-12-01** (a whole Can't Stop hot-seat game, Friendly mode, 130 moves,
both seats): the format above, `actDiceChoice` and `actContinueChoice` (`true` and
`false`). A success answers `{status: 1}`. Every other row below is from client code only. The server's confirm token binds everything except the
`lock`.

| Game | Action | Arguments | Tool |
|---|---|---|---|
| Can't Stop | `actDiceChoice` | `combo_id` (0-2, index into `possibleMoves`), `combo_side` (0 or 1; 0 for a `both` option) | `bga_cantstop_choose_dice` |
| Can't Stop | `actContinueChoice` | `continue` (`true` roll again, `false` stop) | `bga_cantstop_continue` |
| Can't Stop | `actFailConfirm` | none | `bga_cantstop_confirm_bust` |
| Pickomino | `RollDice` | `lastop` | `bga_pickomino_roll` |
| Pickomino | `getadie` | `die`, `lastop` | `bga_pickomino_take_die` |
| Pickomino | `getatile` | `from`, `pid`, `lastop` | `bga_pickomino_take_tile` |
| Downforce | `placeAuction` / `passAuction` | `card` / none | `bga_downforce_bid` |
| Downforce | `placeSpeedCard` | `card_id` | `bga_downforce_play_speed_card` |
| Downforce | `moveCar` | `color`, `destination`, optional `use_best` | `bga_downforce_move_car` |
| Downforce | `declineMovement` | none | `bga_downforce_decline_move` |
| Downforce | `keepPower` | `power` | `bga_downforce_choose` (`power`) |
| Downforce | `jokerColorchosen` / `betColorchosen` / `colorToRemoveChosen` | `color` | `bga_downforce_choose` (`joker_color` / `bet_color` / `color_to_remove`) |
| Downforce | `movementOrderChosen` | `order` (e.g. `inverse`) | `bga_downforce_choose` (`movement_order`) |
| 6 nimmt! | `actCardSelect` | `card_id` (the card's id, not its number) | `bga_sechsnimmt_play_card` |
| 6 nimmt! | `actTakeRow` / `actRowSelect` | `row_id` (1-4) | `bga_sechsnimmt_take_row` |
| Heat | `actPlan` | `cardIds` (JSON list of card ids; their count is the gear) | `bga_perform_action` / `bga_play_recommended` |
| Heat | `actChooseSpeed` | `speed`, `choice` (JSON of `args.speeds[speed].choices[0]`) | `bga_perform_action` / `bga_play_recommended` |
| Heat | `actReact` | `symbol`, `entries` (JSON list of the symbol's entry keys), `n` | `bga_perform_action` / `bga_play_recommended` |
| Heat | `actPassReact` | none | `bga_perform_action` / `bga_play_recommended` |
| Heat | `actSlipstream` | `speed` (a key of `args.speeds`; `0` declines) | `bga_perform_action` / `bga_play_recommended` |
| Heat | `actCheckCorner` | none | `bga_perform_action` / `bga_play_recommended` |
| Heat | `actDiscard` | `cardIds` (JSON list; `"[]"` keeps the hand) | `bga_perform_action` / `bga_play_recommended` |
| Heat | `actCryCauseNotEnoughHeatToPay` / `actConfirmResults` | none | `bga_perform_action` |
| Any | any `<action>` | raw args (`lock`, `table` and `noerrortracking` are refused) | `bga_perform_action` |

- Pickomino's game client sends these through `bgaPerformAction`. `lastop` is the
  highest `op_id` in gamedatas `op`. `getadie`'s `die` is the face (6 = worm).
  `getatile` takes `from` = the grill tile with `pid` = 0, or for a steal `from` = the
  owner's position counted on from the player (1 = next seat) with `pid` = the owner's
  id. **Verified live 2026-12-01** (a whole hot-seat game): `RollDice`, `getadie`,
  `getatile` (grill and steal).
- Heat has no typed tools: its actions go through `bga_perform_action` (or the advisor's
  `bga_play_recommended`). **Verified live 2026-12-02** (hot-seat races 956863919 and
  956880512, Friendly mode, both seats, to the finish): `actPlan`, `actChooseSpeed`,
  `actReact` (adrenaline, cooldown), `actPassReact`, `actSlipstream` (a speed and `0`),
  `actCheckCorner`, `actDiscard` (`"[]"` and a card). `actCryCauseNotEnoughHeatToPay` and
  `actConfirmResults` are still unseen. The corner data the advisor reads is in
  `circuitDatas.corners` and `args._private.cells` (see the heat plugin's notes, src/plugins/heat.ts).
- **Preview `caveat`.** A move preview carries `caveat` (the "not yet seen to work live"
  warning) only for an action whose `verified` flag is false. Previews of live-verified
  actions omit the field, so a caller must treat it as optional. This changed with the
  Can't Stop autoplay (#2): before it, every preview carried `caveat`.
- **Outcomes.** A move answers with the same envelope. A refusal envelope or a 4xx
  means nothing was played, and the error is returned. A 5xx, a timeout, or any
  transport failure that may have come after sending (a reset connection, a body cut
  off mid-read) is an unknown outcome (`WriteOutcomeUnknownError`): the move may
  have been played. Only a failure provably before sending (DNS, a refused
  connection, a certificate error) stays a plain error. Re-read the game state; never resend blindly.
- **Unverified rows**: make the first one at a friendly / unranked table, then check
  the game page. Once an action has been seen to work, set `verified: true` on its
  `ActionSpec` in its plugin, src/plugins/<game>.ts (every tool that sends it follows) and update
  this section.
- **Ranked or not** is game option 201 ("Game mode": 0 Normal, 1 Friendly, 2 Arena),
  flat in the table list and `{name, values, value}` in the single-table read. The
  `unranked` field stayed `"0"` on a Friendly table, so it is only the fallback.
