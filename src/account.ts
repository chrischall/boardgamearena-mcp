// The signed-in account, from BGA's own "who am I" request.
//
// GET account/account/getInfo.html → data = the account (live 2026-12-02; the site's
// svelte bundle loads it the same way). It holds personal data (email, birthdate,
// city, gender, age…): only the ALLOWLISTED fields below ever leave this module.
// `is_premium` is "1"/"0"; `game_access_list` is keyed by game id (PHP `[]` when
// empty) and lists premium games the account may play without premium. BGA's lobby
// lets you create a premium game's table when premium OR the game is in that list.

import { phpAssoc, type BgaClient } from './client.js';

type Rec = Record<string, unknown>;
const str = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : undefined;
const flag = (v: unknown): boolean | undefined =>
  v === true || v === 1 || v === '1' ? true : v === false || v === 0 || v === '0' ? false : undefined;

export const ACCOUNT_PATH = 'account/account/getInfo.html';

export interface Account {
  user_id: string | undefined;
  name: string | undefined;
  premium: boolean | undefined;
  beginner: boolean | undefined;
  /** BGA's reputation (%), what a table's reputation filter compares. */
  karma: number | undefined;
  games_played: number | undefined;
  /** Premium games this account may play without premium. */
  premium_game_access: string[];
}

const num = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};

/** The allowlisted view of a getInfo answer. Nothing else is read. */
export function projectAccount(raw: unknown): Account {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Rec;
  return {
    user_id: str(r.id),
    name: str(r.fullname),
    premium: flag(r.is_premium),
    beginner: flag(r.is_beginner),
    karma: num(r.karma),
    games_played: num(r.played),
    premium_game_access: Object.keys(phpAssoc(r.game_access_list)),
  };
}

export async function getAccount(client: BgaClient): Promise<Account> {
  return projectAccount(await client.bgaGet(ACCOUNT_PATH));
}

/** Whether BGA's lobby lets this account create a table of a premium game (its own rule). */
export function canPlayPremium(a: Account, gameId: string): boolean | undefined {
  if (a.premium === true) return true;
  if (a.premium_game_access.includes(gameId)) return true;
  return a.premium === false ? false : undefined;
}
