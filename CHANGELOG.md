# Changelog

## [0.2.0](https://github.com/chrischall/boardgamearena-mcp/compare/v0.1.0...v0.2.0) (2026-12-02)


### Features

* **hosting:** ask each connector user for their own Board Game Arena login ([#14](https://github.com/chrischall/boardgamearena-mcp/issues/14)) ([5218c6b](https://github.com/chrischall/boardgamearena-mcp/commit/5218c6be59061d7f29b4245d6233bd9c044da5b1))

## 0.1.0 (2026-12-02)


### Features

* a corner-aware Heat advisor, and generic tools to read any game's data and code ([#9](https://github.com/chrischall/boardgamearena-mcp/issues/9)) ([8083d33](https://github.com/chrischall/boardgamearena-mcp/commit/8083d333bfd7d2b8eb62a16caf47bcdc9a36062e))
* add core reads — list tables, table, game state and history ([77c82f3](https://github.com/chrischall/boardgamearena-mcp/commit/77c82f3d8f766fd83b572b8e34e99646dd9b1fe0))
* **cantstop:** add Can't Stop advisor and confirm-gated moves ([ff6edb3](https://github.com/chrischall/boardgamearena-mcp/commit/ff6edb32ce7e042e82797c8057d6b197e4626f2e))
* **cantstop:** play a whole game — wait for your turn and play the recommended move ([#2](https://github.com/chrischall/boardgamearena-mcp/issues/2)) ([9d4626b](https://github.com/chrischall/boardgamearena-mcp/commit/9d4626b9bd7f741e42bcf097a3ec4c4ae132a558))
* **downforce:** mark the moves a live race used as verified, and name speed cards by type_arg ([#5](https://github.com/chrischall/boardgamearena-mcp/issues/5)) ([7141d20](https://github.com/chrischall/boardgamearena-mcp/commit/7141d204d3e0433268456c941d6e5e8fdb894c4c))
* game plugins — add or replace a game by dropping in one file (BGA_PLUGINS_DIR) ([3cd5dd6](https://github.com/chrischall/boardgamearena-mcp/commit/3cd5dd6cf7755def056572c2b46dc15a6a087307))
* **pickomino,downforce:** add Pickomino advisor, confirm-gated Pickomino and Downforce moves, and bga_perform_action ([e8f6ce9](https://github.com/chrischall/boardgamearena-mcp/commit/e8f6ce99a10a55b0c86daae7d496eb6ba28b7123))
* **pickomino:** play a whole game, and play hot-seat seats with every move tool ([#4](https://github.com/chrischall/boardgamearena-mcp/issues/4)) ([b312c7c](https://github.com/chrischall/boardgamearena-mcp/commit/b312c7ce3114dd9f96030a819a9548bd82e2bbdf))
* play any Board Game Arena game through one set of tools, with the known games built on it ([#8](https://github.com/chrischall/boardgamearena-mcp/issues/8)) ([8c5c647](https://github.com/chrischall/boardgamearena-mcp/commit/8c5c647b99233e82f84ebca606371d45250a4292))
* scaffold boardgamearena-mcp with bridge transport and BGA client ([9a1ad1d](https://github.com/chrischall/boardgamearena-mcp/commit/9a1ad1d757a817683711dea19f021e5f80dc26e5))
* **sechsnimmt:** advise and play 6 nimmt!, live-verified by a whole game ([#6](https://github.com/chrischall/boardgamearena-mcp/issues/6)) ([7626561](https://github.com/chrischall/boardgamearena-mcp/commit/7626561e6330b5bb7213bbf395859330041e78fa))
* sign in to Board Game Arena directly with BGA_USERNAME / BGA_PASSWORD; the browser bridge becomes the fallback ([#13](https://github.com/chrischall/boardgamearena-mcp/issues/13)) ([f5b4af4](https://github.com/chrischall/boardgamearena-mcp/commit/f5b4af4bcd7d43f01850c206f84a067bdd053dcf))
* **skill:** add boardgamearena-fpx skill for reading and playing BGA from a shell ([6cef383](https://github.com/chrischall/boardgamearena-mcp/commit/6cef383609257443f104f7bc942dd9c408a50e4e))


### Bug Fixes

* bga_wait_for_turn waits on the others once none of your seats is left to act in a simultaneous state ([3cd5dd6](https://github.com/chrischall/boardgamearena-mcp/commit/3cd5dd6cf7755def056572c2b46dc15a6a087307))
* report finished tables and endpoint HTML answers as BGA errors, not sign-in failures ([39e08ad](https://github.com/chrischall/boardgamearena-mcp/commit/39e08ad51fc2e81632409ea8206b23d28ee51f3f))


### Documentation

* add README, CLAUDE.md and BGA wire reference ([cc15824](https://github.com/chrischall/boardgamearena-mcp/commit/cc158243e32ac1816e48fafee0a246895a87d78e))
* move previews carry `caveat` only for actions not yet live-verified; previews of verified actions omit it (changed in [#2](https://github.com/chrischall/boardgamearena-mcp/issues/2)), so treat the field as optional ([3cd5dd6](https://github.com/chrischall/boardgamearena-mcp/commit/3cd5dd6cf7755def056572c2b46dc15a6a087307))
