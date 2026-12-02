---
name: boardgamearena-mcp
description: This skill should be used when the user asks about their Board Game Arena (boardgamearena.com, BGA) games through the boardgamearena-mcp server's bga_* tools. Triggers on "my BGA games", "Board Game Arena", "is it my turn", "Can't Stop", "Pickomino", "Downforce", or a BGA table link.
---

# Board Game Arena (boardgamearena-mcp)

Access to the user's Board Game Arena account through their signed-in browser
tab (ContextMint Bridge + fetchproxy).

**Ranked play:** outside assistance in RANKED Board Game Arena games breaks BGA's
rules. Use advice and move tools only at friendly / unranked tables, and say so
when a table is ranked.

## Start here

- **Something broken?** `bga_healthcheck` says which hop failed: the bridge, the
  extension pairing (it prints the pair code to approve), or the BGA sign-in.
- **Which games need me?** `bga_list_tables` — your tables in play, whether each
  is ranked, and whose turn it is (`turn`: yours / waiting / everyone / unknown).
- **What is going on at a table?** `bga_get_game_state {table_id}` — the current
  state by name, the choices on offer (`state.args`), whose turn, scores, and the
  game's own fields under `game_data`. `bga_get_table` for the table record;
  `bga_get_history` for the game log as text (`last` = newest N moves).

## In context groups

All tools are in the `work` group. The canonical read is `bga_list_tables`
(what's new — which games are waiting on you; no subject), with `view: "brief"`
answering one line per table. A compound ask ("…and is it my turn anywhere?")
reaches this MCP through the group's intent call, not by name. When the paired
browser is closed or signed out, the group answers that the browser is needed.
