# CLAUDE.md — boardgamearena-mcp

Board Game Arena MCP with two transports. **Direct sign-in is the default**: with
`BGA_USERNAME` + `BGA_PASSWORD` set, the process signs in itself
(`src/transport-direct.ts`). Without them it falls back to the fetchproxy bridge,
where every request rides the user's signed-in `boardgamearena.com` tab. Its scope is
**advice plus confirm-gated moves** for Can't Stop, Pickomino, Downforce and 6 nimmt!
(`sechsnimmt`), plus
generic reads and a generic action tool.

## What is true only of this repo

- **Ranked play (owner decision 2026-12-01).** BGA treats outside assistance in
  ranked games as cheating. The full sentence (`RANKED_RULE`, src/view.ts) is sent
  once in the server's MCP instructions (src/instructions.ts, with the turn loop) and in
  advisor results' `warning`; descriptions carry the short tag `RANKED_WARNING`, which
  must appear on every advisor, `bga_get_game_state`, every move tool and the other
  tools that had the full sentence (pinned in `tests/instructions.test.ts`). Keep the
  tag on the tools: mcp-host's aggregate connector drops server instructions.
  `tests/docs.test.ts` enforces this for any new tool, and the plugin framework
  (`pluginToolDescription`, src/plugin-host/tools.ts) appends it to any plugin
  tool that leaves it out (plus the confirm-flow sentence on a move). Every move preview carries
  `ranked` and `ranked_note` (`rankedNote` in src/tools/moves.ts). `unranked: "0"`
  means ranked, and a missing flag is treated as ranked.
- **Direct sign-in (owner decision 2026-12-02: default, bridge as fallback).**
  `GET /account` (any page carries a token, even anonymous, with a NEGATIVE
  `user_id`), then `POST /account/auth/loginUserWithPassword.html` form
  `{username, password, remember_me, request_token}` plus `X-Request-Token`. The apex
  302s to `en.boardgamearena.com`, which the transport pins. A wrong password
  (`data.failed`) is FINAL for the process and a lockout (`data.wait_until`) is held
  until it ends: BGA locks after 3 wrong attempts, so never add a retry. The signed-in
  cookies and pinned host are saved (`src/session-cache.ts`: 0600 under
  `MCP_DATA_DIR`/`HOME`, bound to a salted digest of username + password, read once per
  process), so a restart does not post the password; `reauthenticate()` and a rejected
  password clear the file. In direct mode, a session page without a positive user id makes the
  client call `transport.reauthenticate()` once. The password is never logged, put in
  an error, or returned. Verified live 2026-12-02 (the owner's account: sign-in, then the
  session page and a table-list XHR over the direct session).
- **Request token.** Every XHR sends `X-Request-Token` (scraped from
  `requestToken: '…'` on `/gameinprogress`) plus `X-Requested-With`. The user id
  comes from the same page. `src/client.ts` reads the page once (single-flight).
  It re-reads the page and retries exactly once on 401/403, on an HTML answer, or
  on a stale-token envelope: `code` 806, or an error matching `/request.?token/i`
  (a game's "not enough tokens" refusal is not one). A page with no token, or with
  a token but no positive `user_id` (an anonymous visitor's is negative), is
  signed out (`BgaSessionError`) in both modes. Never log or return the token.
- **Envelope and PHP maps.** A JSON answer is `{status: 1, data}` on success and
  `{status: "0", error}` on failure. PHP sends an empty map as `[]` and a
  `0..n-1`-keyed map as a list. `phpAssoc` handles both (src/records.ts holds it with
  `asRec`, `str` and `int`: import them, do not redefine them), and `data.tables` is
  normalised in the client. Can't Stop `columns` can be `["8"]`.
- **Listing tables needs `status`.** `tableinfos.html` without `status=play`
  times out server-side.
- **Game URLs use the table's `gameserver`.** The path is
  `/<gameserver>/<game>/<game>/…`. On the wrong server it is an error page, so
  always read the table record first (`gameRefOf`). `gamestate.name` is null:
  map `gamestate.id` through `gamestates` (`stateName`).
- **Can't Stop heights count DOWN.** Steps climbed = column length − height, and
  height 0 means the column is won. This was verified against
  docs/recon/cantstop-history.json. Don't "fix" it to count up.
- **Move format: live-verified; per-game actions: only where seen.** Each move
  is a GET `…/<action>.html?<args>&lock=<uuid>&table=<id>&noerrortracking=true`
  (plus `testuser=<seat>` for a hot-seat seat). A whole Can't Stop game
  (2026-12-01, 130 moves) verified the format and `actDiceChoice` /
  `actContinueChoice`. Whether an action is verified lives in ONE place, its
  game plugin's `ActionSpec.verified` (src/plugins/<game>.ts); `gatedMove` reads
  it and drops `MOVE_CAVEAT` for verified actions, whichever tool sends them
  (typed, `bga_perform_action` or `bga_play_recommended`). `tests/game-modules.test.ts`
  pins the verified list. A whole Pickomino hot-seat game verified `RollDice`,
  `getadie` and `getatile` (grill and steal). A whole Downforce
  hot-seat race verified `placeAuction`, `passAuction`, `placeSpeedCard`,
  `moveCar`, `jokerColorchosen` and `betColorchosen`. A whole 6 nimmt! hot-seat
  game verified `actCardSelect` and `actTakeRow` (not `actRowSelect`). `actFailConfirm`,
  Pickomino's `failedAttempt`, Downforce's `declineMovement` / `keepPower` /
  `colorToRemoveChosen` / `movementOrderChosen` and `bga_perform_action` are
  still unseen and keep `MOVE_CAVEAT` / `FRAMEWORK_DERIVED`. Mark an action verified only after seeing it work live,
  and update docs/BGA-API.md at the same time.
- **Ranked = game option 201, not `unranked`.** Option 201 is "Game mode":
  0 Normal, 1 Friendly, 2 Arena. A Friendly table still had `unranked: "0"`.
  The table list sends options flat (`"1"`); the single-table read sends
  `{name, values, value}`. `isRanked` reads both, then falls back to `unranked`.
- **Hot seat.** Extra seats a user plays from their own account are named
  `_hotseat01`… in the table record; BGA's client sends their moves with
  `testuser=<seat id>`. Every move tool and advisor acts as `actor` (the seat to move), and
  `bga_play_recommended`, `bga_wait_for_turn` and `bga_list_tables` treat a hot-seat seat's
  turn as the user's, through one classifier (`classifyTurn`, src/tools/moves.ts).
- **Pickomino has no board in gamedatas, only an op log** (`op`: `{op_id,
  op_op, op_args}`), which its client replays. `src/games/pickomino-state.ts`
  rebuilds the position from it; the op formats are documented there and the
  live capture is `docs/recon/pickomino-ops.json`. `lastop` = the highest op_id.
  A bust ends the turn server-side (`FAILED`): no `failedAttempt` is sent, and
  a reader that tracks its own moves instead of the ops drifts.
- **Downforce speed cards are named by `type_arg`, not card id.** `hand` is
  `{<card id>: {id, type_arg, …}}` and `speed_cards` is keyed by `type_arg`
  (`[[spaces, colour], …]`). `placeAuction {card}` and `placeSpeedCard
  {card_id}` take the `type_arg`; the card id is refused ("not in your hand").
  The tools still pass ids raw; the field list is in docs/BGA-API.md.
- **6 nimmt! hands are private.** A hot-seat seat's hand is only in gamedatas read
  with `testuser=<seat>`, so `readGameTable` re-reads the table as the hot-seat
  seat it plays for. Where several players act at once (`multipleactiveplayer`),
  `active_player` names no one in particular: the user plays first while in
  `gamestate.multiactive`, then each hot-seat seat still in it
  (`activeHotseat`). `actCardSelect` takes the card's id, not its number
  (`type_arg`). The advisor (src/games/sechsnimmt.ts) models the standard game
  only, not the professional variant.
- **Every move is `confirmWrite`-gated** (src/tools/gate.ts `gatedMove`; split
  from src/tools/moves.ts so the plugin SDK can import moves.ts without a cycle
  through the registry). The
  token binds the request without `lock`, plus the user, the table and
  `notifications.move_nbr`. A 5xx, a timeout, or any transport failure that may
  have come after sending (a reset socket, a body cut off mid-read) is
  `WriteOutcomeUnknownError` and yields a `status: "unknown"` result, never a
  blind retry. Only a failure provably before sending (DNS, a refused connection,
  a certificate error, a failed sign-in, a bridge that reached no tab) stays a plain
  error (`mayHaveBeenSent` in src/client.ts). Adding a move tool means adding it to MOVES in
  `tests/tool-annotations.test.ts` on purpose.
- **Table set-up** (src/tools/table-setup.ts, docs/BGA-API.md "Tables"): the lobby's
  own requests, each `confirmWrite`-gated. Verified live 2026-12-02: find, create,
  open, start, leave, join (a stranger's table, left before it started). Accept was only
  seen refused, so it keeps `TABLE_CAVEAT` (`verified: false`). BGA answers a leave "ok"
  even when you are not seated, so join and leave read the seats back. **Realtime vs turn-based is option 200, not `gamemode`**: set
  200 BEFORE 201 (changing 200 resets 201 to Normal). A new table is Friendly
  (201 = 1) unless `ranked: true`; BGA then makes a realtime one friends-only
  (200 = 9). A filled turn-based table starts itself (`asyncplay`); turn-based
  games in play are `asyncplay`, not `play`. Create compares the read-back game mode and
  speed class (200 < 10 realtime) with the request and answers `partial` on a mismatch.
  Previews and write results carry no player names or group names (`safeTableView`) and
  `bga_answer` only as a scalar. Unknown outcomes point at `bga_list_tables
  {include_open: true}` (adds `status=open`). The catalogue is memoised for an hour.
- **Chat** (src/tools/chat.ts, docs/BGA-API.md "Chat"): `bga_get_chat` reads
  `table/table/chatHistory.html` (`type` table / privatechat, paging with `before`; never
  `all=true`, which BGA refuses to players: "Access restricted"); `bga_send_chat` POSTs a form (`bgaPostAction`, the only POST
  besides sign-in) to `say.html` `{table, msg}` or `say_private.html` `{to, msg}`, as
  BGA's chat input does. Verified live 2026-12-11: the table send and the table read. The
  private send is from site code only and keeps `CHAT_CAVEAT` until it is seen live. The send is `confirmWrite`-gated; its preview carries ids and the
  user's message, never other players' names or messages; a private chat's `status`
  `underage`/`admin` refuses, `newchat` warns about unsolicited messages.
- **The account** (src/account.ts): `account/account/getInfo.html`, BGA's own "who am I"
  (verified live 2026-12-02). It carries personal data (email, birthdate, city, gender,
  age): only the allowlist in `projectAccount` (id, name, premium, beginner, karma,
  games played, premium-game access) may leave that module; tests/account.test.ts checks.
  The create preview applies the lobby's premium rule (`canPlayPremium`).
- **Context-group hints** (`src/tools/hints.ts`): every tool except the
  healthcheck is in group `work`. `bga_list_tables` is canonical (whats-new, with
  a `brief` view). `tests/mint-hints.test.ts` holds the intent table.
- **Fixtures.** `docs/recon/*.json` are live Can't Stop captures used by tests.
  `tests/fixtures.ts` and `tests/helpers.ts` use synthetic tokens and ids. Never
  add a captured response containing real tokens or other players' private data.
- **Testing.** The tests run offline, on the recon fixtures and `StubTransport`
  (tests/helpers.ts): CI has no BGA account.
- **Game plugins sit under every tool** (docs/PLUGINS.md). One file per game,
  `src/plugins/<game>.ts`, default-exports a `GamePlugin` (src/plugin-sdk.ts,
  `apiVersion: 1`): actions (arguments, meaning, sending tool, verified), data
  notes, a position reader, an advisor (`recommend`), args the table fills in
  (`fillArgs`, e.g. Pickomino `lastop`) and its typed tools. Generic code has no
  per-game names: it iterates the active plugins (src/plugin-host/registry.ts).
  `bga_get_game_state` adds `game_view`, `bga_game_actions` adds `known` specs
  and `game_notes`, `bga_perform_action` checks arguments and fills them,
  `bga_play_recommended` runs the advisor, and `registerPluginTools`
  (src/plugin-host/tools.ts) registers each plugin's typed tools, deriving
  annotations and hints from the tool's `kind` (`move` / `advice` / `calc`).
  A built-in plugin imports only `../plugin-sdk.js` and its own logic in
  `src/games/` (tests/plugins.test.ts checks). `src/plugin-host/builtins.generated.ts`
  is generated from the directory by `scripts/gen-plugins.mjs` (`npm run
  gen:plugins`, run by build / typecheck / bundle) and is committed; never edit
  it by hand. At boot index.ts activates the built-ins plus every `.js`/`.mjs` in
  `BGA_PLUGINS_DIR` (default `~/.boardgamearena-mcp/plugins`,
  src/plugin-host/loader.ts); a dropped-in plugin for a built-in game overrides
  it, and an invalid one, or one with a tool named like a core tool (`coreToolNames`,
  src/core-tools.ts), is skipped with a stderr warning. Plugin tools register after the
  core tools (`CORE_REGISTRARS`), so a clash that slips through skips the plugin tool. A new game = a plugin
  file (+ an advisor for autoplay); typed tools are optional sugar.
- **Heat advisor** (src/games/heat.ts) plays by the corner rule from the rules
  text: crossing a corner line over its limit costs Heat = the difference; an
  engine that cannot pay spins out (back, gear 1, +1/+2 Stress). It reads
  `args._private.cells` (cells[s] = where speed s lands) and
  `circuitDatas.corners[pos].sector` (entering another sector = crossing that
  corner), scores every gear (±2 costs 1 Heat) × hand with Stress flips as
  uniform 1-4, and looks one turn ahead. A speed-maximising policy never
  finished a race: it spent the engine and spun out into an all-Stress deck.
- **Generic play.** `bga_game_actions` reads the game's public client code from
  `x.boardgamearena.net/data/themereleases/current/games/<game>/<version>/`
  (`modules/js/Game.js` for ES-module games, else `<game>.js`); the version comes
  from the game page `/<gameserver>/<game>?table=<id>` (through the bridge), remembered
  per table for 5 minutes.
  `bga_game_rules` reads `gamelist/gameDetails.html?game=` (answers `{status,
  results}`, not `data`) and the wiki's `Gamehelp<game>` / `Tips <game>` from
  `en.doc.boardgamearena.com/api.php` (direct). Both direct fetches go through
  the client's injectable `codeFetch` and are pinned to those URL shapes; tests
  stub them with `stubCode` (tests/helpers.ts). Wiki text is untrusted (and
  adversarial input must stay linear in `src/wiki.ts`: no nested/overlapping quantifiers).
  A failed wiki read gives `rules_unavailable` / `tips_unavailable` beside BGA's own
  details and is not cached. The brief `bga_get_game_state` swaps `game_data` over 20,000
  chars for `game_data_outline` (as `bga_game_data` caps).
  `bga_game_data` (src/tools/game-data.ts) exposes the whole gamedatas as the
  seat to act: an outline (`outline` in src/game-data.ts: named-field records
  stay expanded, id-keyed maps and lists show size + one entry's shape) or a
  dotted path; `bga_search_game_code` greps the cached client code. Rules
  (what matters) + data (where) + code (what a field means) is the generic
  route to a game with no advisor; state args alone do not carry the board.
- Wire reference: `docs/BGA-API.md`. For shell access without the server, use
  `skills/boardgamearena-fpx/` (`scripts/bga.sh`, profile `bga`).
- **Skills.** The `<!-- fleet:* -->` sections of `skills/boardgamearena-mcp/SKILL.md` are
  generated from manifest.json, mint.yaml and the served `_meta.mint`: after a build run
  `npx mcp-utils-skill-sections --write` (`npm run skills:check` verifies); write only
  below the closing markers. `skills/boardgamearena-fpx/references/SETUP.md` is an
  unedited copy of `@fetchproxy/cli`'s `skill-reference/SETUP.md` (tests/fpx-skill.test.ts
  pins it): after bumping the CLI, copy it again.

## Commands

`npm run build` (gen:plugins + tsc --noEmit + `mcp-utils-bundle`) · `npm test` (typecheck of
src + tests, then vitest) · `npm run typecheck` · `npm run gen:plugins` · `npm run skills:check` ·
`node ~/git/mcp-utils/scripts/audit-annotations.mjs dist/bundle.js --strict`
(the entry file comes FIRST).

Logging goes to stderr only; stdout is the JSON-RPC channel.

Rules shared by every fleet repo (releases, versioned files, server.json limits, packaging): `chrischall/workflows` `docs/fleet-conventions.md`.
