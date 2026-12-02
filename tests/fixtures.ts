import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { USER_ID } from './helpers.js';

/**
 * Fixtures. The Can't Stop gamedatas + history are the live captures in
 * docs/recon (synthetic ids/names). The table records are SYNTHETIC and carry
 * only the fields docs/PLAN.md lists as verified for a table record.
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
    options: { '201': { value: '1' } },
    progression: '12',
    ...over,
  };
}
