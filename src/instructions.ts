// The server's MCP instructions, sent once at `initialize` (runMcp `instructions`, mcp-utils 3.11).
// They carry the ranked-play rule in full and the turn loop the tools implement, so the tool
// descriptions need only a short ranked tag (RANKED_WARNING). The tag stays on every tool anyway:
// some clients (mcp-host's aggregate connector) drop server instructions.
// tests/instructions.test.ts checks every bga_* name here is a registered tool.
import { RANKED_RULE } from './view.js';

export const SERVER_INSTRUCTIONS = [
  'Board Game Arena (BGA): read your tables and games, get advice, and make moves.',
  RANKED_RULE,
  'Tables: bga_list_tables lists the tables you play at and whose turn it is; bga_find_tables, bga_create_table ' +
    '(Friendly unless ranked is set), bga_join_table and bga_start_table set one up.',
  'Turn loop: bga_wait_for_turn until it is your move, then bga_get_game_state (the state, its possible actions ' +
    'and args), then advice (bga_cantstop_advise reads the table; bga_pickomino_advise and bga_sechsnimmt_advise ' +
    'take the position you give), then play with the game\'s typed move tool, or bga_play_recommended to play ' +
    'the advisor\'s move. Loop bga_wait_for_turn and bga_play_recommended to play a whole game.',
  'bga_play_recommended and the per-game *_play_recommended tools are REFUSED on ranked tables and when the ' +
    'ranked flag is unknown.',
  'A game with no tools of its own: bga_game_rules, bga_game_data and bga_game_actions, then bga_perform_action.',
  'Ids and arguments come from bga_get_game_state: pass them exactly as BGA sends them.',
  'Every move and table change asks the user to confirm first (a prompt, or a preview and a confirmToken); a ' +
    'move\'s preview says whether the table is ranked.',
].join('\n');
