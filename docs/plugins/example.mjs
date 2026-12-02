// A minimal game plugin for boardgamearena-mcp (docs/PLUGINS.md). Copy it into
// ~/.boardgamearena-mcp/plugins/ (or $BGA_PLUGINS_DIR), rename the game, and
// restart the server. "mygame" is a placeholder: nothing here was seen to work
// live, so every action is `verified: false` and its moves carry the caveat.

export default (sdk) => ({
  apiVersion: 1,
  game: 'mygame', // the BGA game name, as in the table's URL
  label: 'My Game',

  // Each action as the game's own client sends it (bga_game_actions shows them).
  actions: [
    { name: 'actTakeCard', args: { card_id: "the card's id from gamedatas hand" }, verified: false, tool: 'bga_mygame_take_card' },
    { name: 'actPass', args: {}, verified: false, tool: 'bga_perform_action' },
  ],

  // What a player of this game needs to know about its data (shown by bga_get_game_state and bga_game_actions).
  notes: ['hand is {<card id>: {id, type_arg}}; type_arg is the card value.'],

  // bga_get_game_state's game_view.position: the position decoded for the seat read (`actor`).
  position: (gd) => ({ hand: Object.values(sdk.phpAssoc(gd.hand)).map((c) => Number(c.type_arg)) }),

  // The advisor bga_play_recommended runs: the move for the pending decision, or throw when there is none.
  recommend: ({ gd, tableId }) => {
    if (sdk.stateName(gd) !== 'playerTurn') {
      throw new sdk.McpToolError(`Table ${tableId} has no My Game decision to play.`, { hint: 'bga_wait_for_turn waits until there is.' });
    }
    const cards = Object.values(sdk.phpAssoc(gd.hand));
    if (cards.length === 0) return { action: 'actPass', args: {}, label: 'Pass', why: 'No card in hand.' };
    const best = cards.reduce((a, b) => (Number(b.type_arg) > Number(a.type_arg) ? b : a));
    return { action: 'actTakeCard', args: { card_id: best.id }, label: `Take card ${best.type_arg}`, why: 'The highest card.' };
  },

  // Optional typed tools. The server adds RANKED_WARNING, the confirm flow and confirmToken to a move.
  tools: [
    {
      name: 'bga_mygame_take_card',
      title: 'My Game: take a card',
      kind: 'move',
      description: 'Take a card in My Game at a Board Game Arena table (action actTakeCard), by its value.',
      aliases: ['take a card'],
      input: {
        table_id: sdk.tableIdArg,
        value: sdk.z.coerce.number().int().describe("The card's value."),
      },
      handler: async ({ table_id, value, confirmToken }, kit) => {
        const plan = await kit.read(table_id); // refuses a table of another game
        sdk.refuseIfNotMyTurn(plan, 'bga_list_tables shows which tables are waiting on you.');
        const card = Object.values(sdk.phpAssoc(plan.gd.hand)).find((c) => Number(c.type_arg) === value);
        if (!card) throw new sdk.McpToolError(`No ${value} in the hand at table ${table_id}.`, {});
        return kit.send({
          action: 'actTakeCard',
          summary: `Take card ${value} at My Game table ${plan.ref.tableId}`,
          plan,
          gameArgs: { card_id: card.id },
          preview: { move: `Take card ${value}`, ...sdk.stateNote(plan) },
          args: { table_id, value },
          confirmToken,
        });
      },
    },
  ],
});
