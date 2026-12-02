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
