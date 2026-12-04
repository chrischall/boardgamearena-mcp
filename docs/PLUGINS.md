# Writing a game plugin

Everything this server knows about one game lives in one file: a **game plugin**. It
holds the game's actions (and which were seen to work live), notes about its data, a
position reader, an advisor, and any typed tools the game wants. The generic tools use
every loaded plugin with no other edit:

- `bga_get_game_state` adds `game_view` (the plugin's `position`, `notes` and the tools
  that send its actions);
- `bga_game_actions` adds each known action's arguments as `known`, and `game_notes`;
- `bga_perform_action` checks a known action's arguments and fills in `fillArgs`;
- `bga_play_recommended` runs the plugin's `recommend`;
- every move drops the "not yet live-verified" caveat for an action marked `verified`.

## Where plugins come from

| Kind | Where | How it is wired |
|---|---|---|
| Built-in | `src/plugins/<game>.ts` | `npm run gen:plugins` (run by `npm run build`, `npm run typecheck` and `npm test`) regenerates `src/plugin-host/builtins.generated.ts` from the directory, so adding a file is all it takes |
| Dropped in | any `.js` / `.mjs` in `~/.boardgamearena-mcp/plugins`, or the directory in `BGA_PLUGINS_DIR` | imported at startup, in file-name order |

A dropped-in plugin whose `game` matches a built-in **overrides** it: the built-in,
including its typed tools, is not loaded. A later dropped-in file for the same game
replaces an earlier one. The server logs each override to stderr.

A file that fails to import, throws, or does not match the interface is skipped with a
warning on stderr; the server still starts. So is a plugin with a tool named like one
of the server's own tools (`bga_whoami`, `bga_perform_action`, …), or whose tool name
another plugin already registers. Plugins run inside the server with its full permissions:
only drop in code you trust.

## The interface (`apiVersion: 1`)

The default export is the plugin object, or a function `(sdk) => plugin` (it may be
async). A dropped-in file cannot import this package's modules (the server ships as one
bundle), so use the function form and take everything from `sdk`.

| Field | Required | |
|---|---|---|
| `apiVersion` | yes | `1`. A plugin for another version is skipped. |
| `game` | yes | The BGA game name, as in the table's URL (`/<server>/<game>/…`): lowercase letters, digits, `_`. |
| `label` | yes | The name shown in previews. |
| `actions` | yes | `[{ name, args: {argName: meaning}, verified, tool, states? }]`. `tool` is the tool that sends it: one of your typed tools, or `bga_perform_action`. A meaning that starts with "optional" may be left out. Set `verified: true` only after a whole live game saw the action work. |
| `notes` | yes | Strings: what a player of the game needs to know about its data. |
| `position(gd, actor)` | no | The position decoded from gamedatas, for the seat read. |
| `recommend({gd, actor, tableId})` | no | The advisor: `{action, args, label, why, preview?}` for the pending decision; throw `sdk.McpToolError` when there is none. |
| `fillArgs(gd, action, args)` | no | Arguments the table can fill in (given ones win). |
| `tools` | no | Typed tools, below. |

### Typed tools

Each entry is `{ name, title, kind, description, input, handler, aliases?, untrusted? }`:

- `name`: `bga_` then lowercase letters, digits, `_`; not the name of one of the server's own tools.
- `kind`: `move` (a confirm-gated write), `advice` (reads a table) or `calc` (pure maths
  on what the caller passes; makes no request). Annotations follow the kind.
- `input`: a zod shape built with `sdk.z` (for example `{ table_id: sdk.tableIdArg }`).
  A move gets `confirmToken` added.
- `handler(args, kit)`: `kit.read(tableId)` reads a table of this game (as the hot-seat
  seat to act, when it is one); `kit.send({...})` sends one action through the shared
  confirm gate; `kit.playRecommended(tableId, confirmToken)` plays the advisor's move.
  A move must go through `kit.send` or `kit.playRecommended`.

The framework enforces the ranked-play rule: every plugin tool's description gets
`RANKED_WARNING` (the short ranked tag) if it lacks it, and every move's the confirm-flow sentence.

## The SDK

`src/plugin-sdk.ts` is the whole surface a plugin may use; built-ins import it, a
dropped-in plugin receives it as `sdk`. Types: `GamePlugin`, `ActionSpec`, `PluginTool`,
`ToolKit`, `SendMove`, `PlayContext`, `Recommendation`, `MovePlan`, `QueryValue`.
Values: `PLUGIN_API_VERSION`, `z`, `McpToolError`, `minifiedResult`, `bgaResult`,
`confirmTokenParam`, `tableIdArg`, `phpAssoc`, `stateName`, `turnOf`, `isRanked`,
`tableUrl`, `rankedNote`, `refuseIfNotMyTurn`, `stateNote`, `asRec`, `str`,
`RANKED_WARNING` (short tag, for descriptions), `RANKED_RULE` (the full sentence, for a
result's `warning`), `GATE`, `FRAMEWORK_DERIVED`, and the type-checking helpers
`definePlugin` / `defineTool`.

## A minimal plugin

[`docs/plugins/example.mjs`](plugins/example.mjs) is a complete plugin for a
placeholder game (`mygame`): two actions, a note, a position reader, an advisor and one
typed move. Copy it into the plugins directory, change `game` to the real BGA name and
restart the server. `bga_game_rules`, `bga_game_data` and `bga_game_actions` show what
a game's data and actions are.

```js
export default (sdk) => ({
  apiVersion: 1,
  game: 'mygame',
  label: 'My Game',
  actions: [{ name: 'actPass', args: {}, verified: false, tool: 'bga_perform_action' }],
  notes: ['What the data means.'],
  recommend: () => ({ action: 'actPass', args: {}, label: 'Pass', why: 'Always pass.' }),
});
```
