import { afterEach, describe, expect, it } from 'vitest';
import { parseToolResult } from '@chrischall/mcp-utils/test';
import { SIGNED_IN_PAGE, USER_ID, harnessFor, ok } from './helpers.js';
import { canPlayPremium, projectAccount } from '../src/account.js';

// Synthetic account data only: the keys mirror BGA's getInfo answer (seen live 2026-12-02), the values are invented.

const INFO = {
  id: USER_ID,
  fullname: 'PlayerOne',
  is_premium: '1',
  is_beginner: '0',
  is_visitor: false,
  karma: '97',
  played: '120',
  game_access_list: [],
  // Personal fields BGA also sends: none may reach a tool result.
  email: 'player.one@example.invalid',
  birthdate: '1990-01-01',
  age: '36',
  city: 'Somewhere',
  gender: '1',
  country: { name: 'Nowhere' },
  registration_date: '2020-01-01',
};
const PERSONAL = ['player.one@example.invalid', '1990-01-01', 'Somewhere', 'Nowhere', 'email', 'birthdate', 'city', 'gender'];

let h: Awaited<ReturnType<typeof harnessFor>> | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

describe('the account', () => {
  it('keeps only the allowlisted fields', () => {
    expect(projectAccount(INFO)).toEqual({
      user_id: USER_ID,
      name: 'PlayerOne',
      premium: true,
      beginner: false,
      karma: 97,
      games_played: 120,
      premium_game_access: [],
    });
  });

  it('applies the lobby\'s premium rule: premium, or the game in the access list', () => {
    const free = projectAccount({ ...INFO, is_premium: '0', game_access_list: { '1873': { until: 'x' } } });
    expect(canPlayPremium(projectAccount(INFO), '11')).toBe(true);
    expect(canPlayPremium(free, '1873')).toBe(true);
    expect(canPlayPremium(free, '11')).toBe(false);
    expect(canPlayPremium(projectAccount({}), '11')).toBeUndefined();
  });

  it('bga_whoami answers the account and never personal details', async () => {
    h = await harnessFor({ '/account/account/getInfo.html': ok(INFO) });
    const res = await h.harness.callTool('bga_whoami', {});
    const body = parseToolResult<Record<string, unknown>>(res);
    expect(body).toMatchObject({ user_id: USER_ID, premium: true, karma: 97 });
    const text = JSON.stringify(res);
    expect(PERSONAL.filter((p) => text.includes(p))).toEqual([]);
  });
});

describe('the create preview and premium games', () => {
  const GAMES = [{ id: 1873, name: 'heat', display_name_en: 'Heat', premium: true }];
  const PAGE = SIGNED_IN_PAGE.replace('</script>', `var g = {"game_list":${JSON.stringify(GAMES)}};</script>`);
  const preview = async (info: unknown) => {
    h = await harnessFor({ '/gameinprogress': PAGE, '/account/account/getInfo.html': info });
    const r = parseToolResult<{ preview: Record<string, unknown> }>(await h.harness.callTool('bga_create_table', { game: 'heat' }));
    return r.preview;
  };

  it('says nothing for a premium account', async () => {
    const p = await preview(ok(INFO));
    expect(p.premium_game).toBe(true);
    expect(p.premium_warning).toBeUndefined();
    expect(p.premium_note).toBeUndefined();
  });

  it('warns a non-premium account that BGA will refuse', async () => {
    const p = await preview(ok({ ...INFO, is_premium: '0' }));
    expect(String(p.premium_warning)).toMatch(/will refuse/);
  });

  it('falls back to a note when the account cannot be read', async () => {
    const p = await preview({ status: 500, body: 'oops' });
    expect(String(p.premium_note)).toMatch(/could not tell/);
  });
});
