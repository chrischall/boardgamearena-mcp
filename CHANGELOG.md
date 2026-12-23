# Changelog

## [0.5.2](https://github.com/chrischall/boardgamearena-mcp/compare/v0.5.1...v0.5.2) (2026-12-23)


### Bug Fixes

* **deps:** bump @chrischall/mcp-utils to 3.17.1 ([#71](https://github.com/chrischall/boardgamearena-mcp/issues/71)) ([f534b30](https://github.com/chrischall/boardgamearena-mcp/commit/f534b3096e9369db84f840369d602e8db619cc72))
* **deps:** bump the production-dependencies group with 2 updates ([#69](https://github.com/chrischall/boardgamearena-mcp/issues/69)) ([33b99a4](https://github.com/chrischall/boardgamearena-mcp/commit/33b99a4ce43530b24089cedbe4b5256fc46aa012))

## [0.5.1](https://github.com/chrischall/boardgamearena-mcp/compare/v0.5.0...v0.5.1) (2026-12-21)


### Bug Fixes

* **auth:** keep the sign-in across restarts instead of signing in each time ([#63](https://github.com/chrischall/boardgamearena-mcp/issues/63)) ([f789b4e](https://github.com/chrischall/boardgamearena-mcp/commit/f789b4e947c30de4a9134dbc02fde05085bb0144))
* **deps:** bump @modelcontextprotocol/server from 2.4.0 to 2.5.0 in the production-dependencies group ([#61](https://github.com/chrischall/boardgamearena-mcp/issues/61)) ([17a2e0c](https://github.com/chrischall/boardgamearena-mcp/commit/17a2e0c323485c93220d57eb5e19d761018ee02d))

## [0.5.0](https://github.com/chrischall/boardgamearena-mcp/compare/v0.4.0...v0.5.0) (2026-12-11)


### Features

* add bga_get_chat and bga_send_chat (thanks @hallvardvo) ([#56](https://github.com/chrischall/boardgamearena-mcp/issues/56)) ([0a109ad](https://github.com/chrischall/boardgamearena-mcp/commit/0a109ad32b8581cb4cbe05671d772b3b295564ff))


### Bug Fixes

* **chat:** page back through chat without skipping same-second messages ([#58](https://github.com/chrischall/boardgamearena-mcp/issues/58)) ([97113bb](https://github.com/chrischall/boardgamearena-mcp/commit/97113bb44d5518ebfbd30e1fe0c719bccbb4dff2))

## [0.4.0](https://github.com/chrischall/boardgamearena-mcp/compare/v0.3.0...v0.4.0) (2026-12-09)


### Features

* **server:** send the ranked-games warning and turn loop as MCP server instructions ([#52](https://github.com/chrischall/boardgamearena-mcp/issues/52)) ([0ec4268](https://github.com/chrischall/boardgamearena-mcp/commit/0ec426883356ab73810858a166748d1f61d1c1bf))


### Bug Fixes

* adopt mcp-utils 3.13 shared kit (brief view, mint hints, bridge port) ([#54](https://github.com/chrischall/boardgamearena-mcp/issues/54)) ([beb9047](https://github.com/chrischall/boardgamearena-mcp/commit/beb9047a641a6cd4cdacd9d9611e8ae279ab3040))
* **deps:** bump @chrischall/mcp-utils from 3.13.0 to 3.13.2 in the production-dependencies group ([#55](https://github.com/chrischall/boardgamearena-mcp/issues/55)) ([9c54bf5](https://github.com/chrischall/boardgamearena-mcp/commit/9c54bf51b7f3e08489b1a910d1d2c92b2a2c2fbe))

## [0.3.0](https://github.com/chrischall/boardgamearena-mcp/compare/v0.2.0...v0.3.0) (2026-12-02)


### Features

* bga_whoami shows your account and premium status; the create preview warns only when BGA would refuse ([#20](https://github.com/chrischall/boardgamearena-mcp/issues/20)) ([9bb6981](https://github.com/chrischall/boardgamearena-mcp/commit/9bb6981365394e1277fc01e1877bc3ba43229d7e))
* find, create, join and start Board Game Arena tables ([#16](https://github.com/chrischall/boardgamearena-mcp/issues/16)) ([d61aee1](https://github.com/chrischall/boardgamearena-mcp/commit/d61aee1b72ec2d1e2d5f77652cbea0dc01487d37))


### Bug Fixes

* a crafted wiki page can no longer freeze the server, rules survive a wiki outage, and game state stays a readable size ([#46](https://github.com/chrischall/boardgamearena-mcp/issues/46)) ([d93c4e4](https://github.com/chrischall/boardgamearena-mcp/commit/d93c4e44d1b4f8046e04a51d177a53e6de1e19cb))
* confirm a table join or leave by reading the seats back, and show who a table admits ([#19](https://github.com/chrischall/boardgamearena-mcp/issues/19)) ([47f739a](https://github.com/chrischall/boardgamearena-mcp/commit/47f739a9c36b6dd6bf2c5c284238494ee7c95595))
* count hot-seat and simultaneous turns as yours everywhere, and keep waiting at a table that has not started ([#44](https://github.com/chrischall/boardgamearena-mcp/issues/44)) ([c26769f](https://github.com/chrischall/boardgamearena-mcp/commit/c26769ffdc59327c7bea61e88dbee1e27104b341))
* create realtime tables for real, and keep waiting on turn-based games in play ([#18](https://github.com/chrischall/boardgamearena-mcp/issues/18)) ([0f74c02](https://github.com/chrischall/boardgamearena-mcp/commit/0f74c02cd5a8a30408b52c57b33a131acc7968f6))
* **plugins:** a drop-in plugin can no longer stop the server by reusing a core tool name ([#41](https://github.com/chrischall/boardgamearena-mcp/issues/41)) ([5856303](https://github.com/chrischall/boardgamearena-mcp/commit/5856303537d91fdede5edc447c42249f93ea9875))
* report a dropped connection after a move as an unknown outcome, refuse a signed-out session, and stop mistaking game refusals for a stale token ([#43](https://github.com/chrischall/boardgamearena-mcp/issues/43)) ([71430cc](https://github.com/chrischall/boardgamearena-mcp/commit/71430ccadc40f2a16626d89453d09b2ebdc0087b))
* table set-up checks what BGA actually made, keeps other players' text out of confirmations, and makes fewer requests ([#42](https://github.com/chrischall/boardgamearena-mcp/issues/42)) ([77881d9](https://github.com/chrischall/boardgamearena-mcp/commit/77881d9e13b8fc982974647a23baa0d8d8695d3d))


### Refactor

* one shared module for BGA record readers, and nest advisor move arguments in the preview ([#48](https://github.com/chrischall/boardgamearena-mcp/issues/48)) ([40dcd1a](https://github.com/chrischall/boardgamearena-mcp/commit/40dcd1ab3a903a8ff2b6b722f3e412e6b5621846))


### Documentation

* drop the no-live-calls-while-developing rule ([#22](https://github.com/chrischall/boardgamearena-mcp/issues/22)) ([786914e](https://github.com/chrischall/boardgamearena-mcp/commit/786914ece756888fca29bd42feac287bc26e1229))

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
