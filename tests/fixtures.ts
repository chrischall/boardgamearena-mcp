import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { USER_ID } from './helpers.js';

/**
 * Fixtures. The Can't Stop gamedatas + history are the live captures in
 * docs/recon (synthetic ids/names). The table records are SYNTHETIC and carry
 * only the fields docs/BGA-API.md ("Reads") lists for a table record.
 */
const recon = (name: string): unknown =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../docs/recon/${name}`, import.meta.url)), 'utf8'));

/** `data.data` of a Can't Stop gamedatas answer (state 3 = continueChoice, active player = USER_ID). */
export const cantstopGamedatas = recon('cantstop-gamedatas.json') as Record<string, unknown>;

/** The full envelope of a Can't Stop notificationHistory answer (4 moves). */
export const cantstopHistory = recon('cantstop-history.json') as { status: number; data: { data: unknown[] } };

export const OPPONENT_ID = '1000002';

export const TABLE_ID = 900000001;

export function tableRecord(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: String(TABLE_ID),
    game_name: 'cantstop',
    game_id: '11',
    status: 'play',
    gameserver: '1',
    unranked: '1',
    max_player: '2',
    players: {
      [USER_ID]: { fullname: 'PlayerOne', table_order: '1' },
      [OPPONENT_ID]: { fullname: 'PlayerTwo', table_order: '2' },
    },
    // Live shape: flat option id → value strings; 201 = ranking mode ("0" normal, "1" training).
    options: { '100': '0', '101': '0', '200': '1', '201': '0', '209': '0' },
    progression: '12',
    ...over,
  };
}

/**
 * SYNTHETIC gamedatas for a game with no live capture yet (Pickomino,
 * Downforce): only the framework fields docs/BGA-API.md ("Reads") lists —
 * players, playerorder, gamestate {id, active_player, args}, gamestates
 * {id: {name, type, possibleactions}}, notifications {last_packet_id, move_nbr}.
 * No game-specific field is invented.
 */
export function frameworkGamedatas(
  o: { stateId?: number; stateName?: string; type?: string; possibleactions?: string[]; active?: string; moveNbr?: string } = {},
): Record<string, unknown> {
  const id = String(o.stateId ?? 10);
  return {
    players: {
      [USER_ID]: { player_id: USER_ID, score: '0', color: 'ff0000', name: 'PlayerOne', zombie: 0, eliminated: 0 },
      [OPPONENT_ID]: { player_id: OPPONENT_ID, score: '0', color: '0000ff', name: 'PlayerTwo', zombie: 0, eliminated: 0 },
    },
    playerorder: [USER_ID, OPPONENT_ID],
    gamestate: { id, active_player: o.active ?? USER_ID, args: [] },
    gamestates: {
      [id]: {
        name: o.stateName ?? 'playerTurn',
        type: o.type ?? 'activeplayer',
        possibleactions: o.possibleactions ?? [],
        transitions: {},
      },
    },
    notifications: { last_packet_id: o.moveNbr ?? '7', move_nbr: o.moveNbr ?? '7' },
  };
}
