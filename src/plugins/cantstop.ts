// Can't Stop: the advisor (read-only), three confirm-gated moves and autoplay.
// A whole live game (2026-12-01, 130 moves) verified actDiceChoice and
// actContinueChoice. Column heights count DOWN (src/games/cantstop.ts).

import {
  GATE,
  McpToolError,
  RANKED_RULE,
  RANKED_WARNING,
  asRec,
  bgaResult,
  definePlugin,
  defineTool,
  isRanked,
  rankedNote,
  stateName,
  stateNote,
  str,
  tableIdArg,
  tableUrl,
  z,
  type MovePlan,
  type PlayContext,
  type Recommendation,
  type ToolKit,
} from '../plugin-sdk.js';
import { adviseCantStop, bustProbability, normalizeBoard, optionsFromPossibleMoves } from '../games/cantstop.js';

const NEXT = 'Read the new position with bga_cantstop_advise.';

function recommend(c: PlayContext): Recommendation {
  const state = stateName(c.gd) ?? 'unknown';
  const advice = adviseCantStop(c.gd, c.actor);
  const gsArgs = asRec(asRec(c.gd.gamestate).args);
  const dice = Array.isArray(gsArgs.dice) ? { dice: gsArgs.dice } : {};
  if (state === 'diceChoice') {
    const top = advice.dice_choices?.[0];
    if (!top) throw new McpToolError(`Table ${c.tableId} offers no dice choice to play.`, {});
    return {
      action: 'actDiceChoice',
      args: { combo_id: top.combo_id, combo_side: top.combo_side },
      label: top.label,
      why: `Ranked first of ${advice.dice_choices!.length}: progress ${top.progress}, bust chance after ${(top.bust_after * 100).toFixed(1)}%.`,
      preview: dice,
    };
  }
  if (state === 'continueChoice') {
    const r = advice.continue_or_stop!;
    const go = r.recommendation === 'continue';
    const bust = bustProbability(normalizeBoard(c.gd, c.actor).turn);
    return {
      action: 'actContinueChoice',
      args: { continue: go },
      label: go ? 'Roll again (continue)' : 'Stop and save this turn\'s progress',
      why: r.reason,
      preview: { bust_chance_next_roll: `${(bust.probability * 100).toFixed(1)}%`, rule_of_28_agrees: r.signals_agree },
    };
  }
  if (state === 'failConfirm') {
    return { action: 'actFailConfirm', args: {}, label: 'Confirm the bust: no pairing moves a climber', why: 'No pairing can move a climber.', preview: dice };
  }
  throw new McpToolError(`Table ${c.tableId} is in state ${state}: there is no Can't Stop decision to play.`, {
    hint: 'bga_wait_for_turn waits until there is.',
  });
}

/** A move is only offered in its own state, on your turn (or one of your hot-seat seats': `actor`). */
async function readForMove(kit: ToolKit, tableId: number, expected: string): Promise<MovePlan> {
  const t = await kit.read(tableId);
  const state = stateName(t.gd) ?? 'unknown';
  if (state !== expected) {
    throw new McpToolError(`Table ${tableId} is in state ${state}, not ${expected}.`, {
      hint: 'Read the table with bga_cantstop_advise to see which move it is waiting on.',
    });
  }
  const active = str(asRec(t.gd.gamestate).active_player);
  if (active !== t.actor) {
    throw new McpToolError(`It is not your turn at table ${tableId}.`, {
      hint: 'bga_list_tables shows which tables are waiting on you.',
    });
  }
  return t;
}

const die = z.coerce.number().int().min(1).max(6);

export default definePlugin({
  apiVersion: 1,
  game: 'cantstop',
  label: "Can't Stop",
  actions: [
    {
      name: 'actDiceChoice',
      args: {
        combo_id: 'the pairing, 0-2: index into args.possibleMoves',
        combo_side: '0 or 1, which sum of the pairing; 0 for a pairing that moves both columns',
      },
      verified: true,
      tool: 'bga_cantstop_choose_dice',
      states: ['diceChoice'],
    },
    {
      name: 'actContinueChoice',
      args: { continue: 'true to roll again, false to stop and save' },
      verified: true,
      tool: 'bga_cantstop_continue',
      states: ['continueChoice'],
    },
    { name: 'actFailConfirm', args: {}, verified: false, tool: 'bga_cantstop_confirm_bust', states: ['failConfirm'] },
  ],
  notes: [
    'Column heights count DOWN: steps climbed = column length − height; height 0 means the column is won.',
    'bga_cantstop_advise ranks the choices (exact bust odds); bga_play_recommended plays its pick.',
  ],
  position: (gd, actor) => normalizeBoard(gd, actor),
  recommend,
  tools: [
    defineTool({
      name: 'bga_cantstop_advise',
      title: "Can't Stop advice",
      kind: 'advice',
      untrusted: true,
      description:
        "Advise on your Can't Stop turn at a Board Game Arena table. Reads the live position and returns the " +
        'board per column (length, your steps, the neutral climbers\' steps, opponents\' steps, who won it), ' +
        'the exact chance the next roll busts (all 1296 rolls of four dice), and — depending on the state — the ' +
        'dice choices BGA offers ranked best first (progress, columns near the top, fewer new climbers, ' +
        'columns an opponent is not about to win, bust odds after), a continue-or-stop recommendation (exact ' +
        'one-roll expectation, with the "rule of 28" as a second opinion), or that the roll is a bust. Pass ' +
        `\`dice\` to rank a what-if roll instead. ${RANKED_WARNING} Read-only.`,
      aliases: ["can't stop", 'cant stop advice', 'should i stop', 'bust odds', 'which dice'],
      input: {
        table_id: tableIdArg,
        dice: z
          .array(die)
          .length(4)
          .optional()
          .describe('Four dice (1-6) to rank as a what-if roll instead of the position on the table.'),
      },
      handler: async ({ table_id, dice }, kit) => {
        const { rec, gd, me, actor } = await kit.read(table_id);
        const ranked = isRanked(rec);
        // Advised from the seat to act: yours, or the hot-seat seat whose turn it is.
        const advice = adviseCantStop(gd, actor, dice ? { dice } : {});
        const url = tableUrl(rec);
        return bgaResult({
          table_id: String(table_id),
          ranked: ranked ?? 'unknown',
          ...(url ? { url } : {}),
          warning: ranked === false ? RANKED_RULE : `${rankedNote(ranked)} ${RANKED_RULE}`,
          ...(actor !== me ? { seat: `hot-seat player ${actor} (played from your account, as BGA's hot-seat view does)` } : {}),
          ...advice,
        });
      },
    }),

    defineTool({
      name: 'bga_cantstop_choose_dice',
      title: "Can't Stop: choose dice",
      kind: 'move',
      description:
        "Play your Can't Stop dice choice at a Board Game Arena table (state diceChoice): one of the pairings " +
        'BGA offers, by `combo_id` (0-2) and `combo_side` (0 or 1). A pairing that moves both columns is one ' +
        'choice sent as side 0; otherwise each side is its own choice. bga_cantstop_advise lists and ranks them. ' +
        `The preview names the columns and says whether the table is ranked. ${RANKED_WARNING} ${GATE}`,
      aliases: ["can't stop move", 'choose dice', 'pick dice pair'],
      input: {
        table_id: tableIdArg,
        combo_id: z.coerce.number().int().min(0).max(2).describe('The pairing, 0-2, in BGA\'s order.'),
        combo_side: z.coerce
          .number()
          .int()
          .min(0)
          .max(1)
          .optional()
          .describe('Which sum of the pairing, 0 or 1 (default 0; must be 0 when the pairing moves both).'),
      },
      handler: async ({ table_id, combo_id, combo_side, confirmToken }, kit) => {
        const plan = await readForMove(kit, table_id, 'diceChoice');
        const gsArgs = asRec(asRec(plan.gd.gamestate).args);
        const offered = optionsFromPossibleMoves(gsArgs.possibleMoves);
        const side = (combo_side ?? 0) as 0 | 1;
        const pairing = offered.filter((o) => o.combo_id === combo_id);
        if (pairing.some((o) => o.both) && side === 1) {
          throw new McpToolError(`Pairing ${combo_id} moves both columns: send it as combo_side 0.`, {});
        }
        const choice = pairing.find((o) => o.combo_side === side);
        if (!choice) {
          const list = offered.map((o) => `${o.combo_id}/${o.combo_side} → ${o.columns.join('+')}`).join(', ');
          throw new McpToolError(`Pairing ${combo_id} side ${side} is not one of BGA's choices (${list || 'none'}).`, {});
        }
        const label =
          choice.columns.length === 2
            ? choice.columns[0] === choice.columns[1]
              ? `Progress twice on ${choice.columns[0]}`
              : `Progress on ${choice.columns[0]} and ${choice.columns[1]}`
            : `Progress on ${choice.columns[0]}`;
        return kit.send({
          action: 'actDiceChoice',
          summary: `${label} at Can't Stop table ${plan.ref.tableId}`,
          plan,
          gameArgs: { combo_id, combo_side: side },
          preview: {
            move: label,
            columns: choice.columns,
            ...(Array.isArray(gsArgs.dice) ? { dice: gsArgs.dice } : {}),
            ...stateNote(plan),
          },
          args: { table_id, combo_id, combo_side: side },
          confirmToken,
          next: NEXT,
        });
      },
    }),

    defineTool({
      name: 'bga_cantstop_continue',
      title: "Can't Stop: continue or stop",
      kind: 'move',
      description:
        "Decide your Can't Stop turn at a Board Game Arena table (state continueChoice): `continue` rolls again " +
        '(a bust loses this turn\'s progress), `stop` saves the climbers\' progress and ends your turn. The ' +
        'preview shows the exact chance the next roll busts and says whether the table is ranked; ' +
        `bga_cantstop_advise recommends one. ${RANKED_WARNING} ${GATE}`,
      aliases: ["can't stop roll again", 'stop and save', 'keep rolling'],
      input: {
        table_id: tableIdArg,
        choice: z.enum(['continue', 'stop']).describe('"continue" to roll again, "stop" to save and end the turn.'),
      },
      handler: async ({ table_id, choice, confirmToken }, kit) => {
        const plan = await readForMove(kit, table_id, 'continueChoice');
        const go = choice === 'continue';
        const bust = bustProbability(normalizeBoard(plan.gd, plan.actor).turn);
        const label = go ? 'Roll again (continue)' : 'Stop and save this turn\'s progress';
        return kit.send({
          action: 'actContinueChoice',
          summary: `${label} at Can't Stop table ${plan.ref.tableId}`,
          plan,
          gameArgs: { continue: go },
          preview: {
            move: label,
            bust_chance_next_roll: `${(bust.probability * 100).toFixed(1)}% (${bust.bust_rolls} of ${bust.rolls} rolls)`,
            ...stateNote(plan),
          },
          args: { table_id, choice },
          confirmToken,
          next: NEXT,
        });
      },
    }),

    defineTool({
      name: 'bga_cantstop_confirm_bust',
      title: "Can't Stop: confirm a bust",
      kind: 'move',
      description:
        "Confirm a bust in Can't Stop at a Board Game Arena table (state failConfirm): no dice pairing can move a " +
        'climber, so this turn\'s progress is lost and play passes on. The preview says whether the table is ' +
        `ranked. ${RANKED_WARNING} ${GATE}`,
      aliases: ["can't stop bust", 'confirm bust'],
      input: { table_id: tableIdArg },
      handler: async ({ table_id, confirmToken }, kit) => {
        const plan = await readForMove(kit, table_id, 'failConfirm');
        const dice = asRec(asRec(plan.gd.gamestate).args).dice;
        return kit.send({
          action: 'actFailConfirm',
          summary: `Confirm the bust at Can't Stop table ${plan.ref.tableId} (this turn's progress is lost)`,
          plan,
          gameArgs: {},
          preview: { move: 'Confirm the bust: this turn\'s progress is lost', ...(Array.isArray(dice) ? { dice } : {}), ...stateNote(plan) },
          args: { table_id },
          confirmToken,
          next: NEXT,
        });
      },
    }),

    defineTool({
      name: 'bga_cantstop_play_recommended',
      title: "Can't Stop: play the recommended move",
      kind: 'move',
      description:
        "Play the advisor's recommended move for whatever Can't Stop decision is pending at a Board Game Arena " +
        'table: the top-ranked dice pairing (diceChoice), continue or stop as recommended (continueChoice), or ' +
        'confirming a bust (failConfirm) — the same choice bga_cantstop_advise ranks first, sent like the ' +
        'hand-picked move tools. The preview names the move and the reason. At a hot-seat table it also plays the ' +
        'hot-seat seats (from their own point of view, as BGA\'s hot-seat view does). Loop bga_wait_for_turn and ' +
        'this to play a whole game. REFUSED on ranked tables (and when the ranked flag is unknown): autoplay is only for ' +
        `friendly / unranked tables. ${RANKED_WARNING} ${GATE}`,
      aliases: ["play my can't stop turn", 'autoplay', 'play for me', 'make the best move'],
      input: { table_id: tableIdArg },
      handler: ({ table_id, confirmToken }, kit) => kit.playRecommended(table_id, confirmToken),
    }),
  ],
});
