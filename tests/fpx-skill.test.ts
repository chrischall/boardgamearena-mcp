// The boardgamearena-fpx skill's shell helper, executed for real under bash AND
// zsh against a stub `fpx` on PATH (never the live site). The stub answers by
// URL from files in a temp dir and logs every invocation, so each branch —
// token read once, stale-token retry, signed out, bridge down, refusal
// envelope, move preview vs send — is driven and its exit code checked.

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SIGNED_IN_PAGE, SIGNED_OUT_PAGE, TOKEN, USER_ID } from './helpers.js';

const HELPER = fileURLToPath(new URL('../skills/boardgamearena-fpx/scripts/bga.sh', import.meta.url));
const GAMEDATAS = JSON.parse(readFileSync(new URL('../docs/recon/cantstop-gamedatas.json', import.meta.url), 'utf8'));
const HISTORY = readFileSync(new URL('../docs/recon/cantstop-history.json', import.meta.url), 'utf8');

const TABLE_ID = '900000001';
const ORIGIN = 'https://boardgamearena.com';

const STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB_DIR/calls.log"
url="$2"
case "$url" in
  */gameinprogress*) kind=page ;;
  */tablemanager/tablemanager/tableinfos.html*) kind=tables ;;
  */table/table/tableinfos.html*) kind=table ;;
  */gamedatas.html*) kind=gamedatas ;;
  */notificationHistory.html*) kind=history ;;
  *) kind=action ;;
esac
n=$(( $(cat "$STUB_DIR/$kind.count" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$STUB_DIR/$kind.count"
f="$STUB_DIR/$kind.$n"
[ -f "$f" ] || f="$STUB_DIR/$kind"
[ -f "$f" ] && cat "$f"
code=0
[ -f "$STUB_DIR/$kind.exit" ] && code=$(cat "$STUB_DIR/$kind.exit")
exit "$code"
`;

const ok = (data: unknown) => JSON.stringify({ status: 1, data });
const tableRecord = (over: Record<string, unknown> = {}) => ({
  id: TABLE_ID,
  game_name: 'cantstop',
  game_id: '11',
  status: 'play',
  gameserver: '1',
  unranked: '0',
  max_player: '2',
  players: { '1000001': { fullname: 'PlayerOne', table_order: '1' }, '1000002': { fullname: 'PlayerTwo', table_order: '2' } },
  ...over,
});

function which(bin: string): string | undefined {
  const r = spawnSync('/bin/sh', ['-c', `command -v ${bin}`], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : undefined;
}

describe('boardgamearena-fpx skill files', () => {
  const skill = readFileSync(new URL('../skills/boardgamearena-fpx/SKILL.md', import.meta.url), 'utf8');
  const refs = readFileSync(new URL('../skills/boardgamearena-fpx/references/requests.md', import.meta.url), 'utf8');

  it('is named boardgamearena-fpx and ships under skills/ (package files + plugin skills dir)', () => {
    expect(skill).toMatch(/^---\nname: boardgamearena-fpx\ndescription: .+\n---\n/);
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { files: string[] };
    expect(pkg.files).toContain('skills');
    const plugin = JSON.parse(readFileSync(new URL('../.claude-plugin/plugin.json', import.meta.url), 'utf8')) as { skills: string };
    expect(plugin.skills).toBe('./skills/');
  });

  it('warns about ranked play, sets up profile bga, and covers the second-browser pair code', () => {
    expect(skill).toMatch(/RANKED Board Game Arena games breaks BGA's\s+rules/);
    expect(skill).toContain('fpx profile add bga --domain boardgamearena.com');
    expect(skill).toMatch(/second browser/);
    expect(skill).toContain('fpx trust clear fpx-bga');
  });

  it('takes its setup from the shared fpx reference (@fetchproxy/cli skill-reference), copied unedited', () => {
    const shared = readFileSync(new URL('../node_modules/@fetchproxy/cli/skill-reference/SETUP.md', import.meta.url), 'utf8');
    const copy = readFileSync(new URL('../skills/boardgamearena-fpx/references/SETUP.md', import.meta.url), 'utf8');
    expect(copy).toBe(shared);
    expect(skill).toContain('references/SETUP.md');
    expect(skill).toMatch(/8-digit pair code/);
  });

  it('documents every verified request and says which moves are live-verified', () => {
    for (const path of [
      'gameinprogress',
      'tablemanager/tablemanager/tableinfos.html?playersfilter=<me>&status=play',
      'table/table/tableinfos.html?id=<id>',
      '<gameserver>/<game>/<game>/gamedatas.html?table=<id>',
      '<gameserver>/<game>/<game>/notificationHistory.html?table=<id>&from=0&privateinc=1&history=1',
      '<gameserver>/<game>/<game>/<action>.html?<args>&lock=<uuid v4>&table=<id>&noerrortracking=true',
    ]) {
      expect(refs, path).toContain(path);
    }
    expect(refs).toMatch(/live-verified/);
    expect(refs).toMatch(/client code only/);
    expect(skill).toMatch(/verified live/);
    expect(skill).toMatch(/client code only/);
  });
});

const SHELLS: Array<[string, string | undefined, string[]]> = [
  ['bash', which('bash'), ['--noprofile', '--norc', '-c']],
  ['zsh', which('zsh'), ['-f', '-c']],
];

for (const [name, shellPath, flags] of SHELLS) {
  describe.skipIf(!shellPath)(`boardgamearena-fpx bga.sh under ${name}`, () => {
    let dir: string;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'bga-fpx-'));
      writeFileSync(join(dir, 'fpx'), STUB);
      chmodSync(join(dir, 'fpx'), 0o755);
      put('page', SIGNED_IN_PAGE);
      put('tables', ok({ tables: { [TABLE_ID]: tableRecord() }, tableorder: [TABLE_ID] }));
      put('table', ok(tableRecord()));
      put('gamedatas', ok({ data: GAMEDATAS }));
      put('history', HISTORY);
      put('action', ok(null));
    });
    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    function put(file: string, body: string) {
      writeFileSync(join(dir, file), body);
    }

    function run(script: string) {
      const r = spawnSync(shellPath!, [...flags, `source "${HELPER}"\n${script}`], {
        encoding: 'utf8',
        env: { PATH: `${dir}:${process.env.PATH}`, STUB_DIR: dir, HOME: dir },
      });
      const log = join(dir, 'calls.log');
      const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
      return { code: r.status, stdout: r.stdout, stderr: r.stderr, calls };
    }
    const urls = (calls: string[]) => calls.map((c) => c.split(' ')[1]);

    it('reads the token once and lists my tables in play with the token headers', () => {
      const r = run('bga_tables >/dev/null; bga_tables');
      expect(r.stderr).toBe('');
      expect(r.code).toBe(0);
      expect(JSON.parse(r.stdout).data.tableorder).toEqual([TABLE_ID]);
      expect(urls(r.calls)).toEqual([
        `${ORIGIN}/gameinprogress`,
        `${ORIGIN}/tablemanager/tablemanager/tableinfos.html?playersfilter=${USER_ID}&status=play`,
        `${ORIGIN}/tablemanager/tablemanager/tableinfos.html?playersfilter=${USER_ID}&status=play`,
      ]);
      for (const c of r.calls) expect(c).toContain('-p bga');
      expect(r.calls[1]).toContain(`-H X-Request-Token: ${TOKEN}`);
      expect(r.calls[1]).toContain('-H X-Requested-With: XMLHttpRequest');
    });

    it('after bga_init, piped calls reuse the token (a pipe runs the call in a subshell)', () => {
      const r = run('bga_init && bga_tables | cat >/dev/null && bga_table 900000001 | cat >/dev/null');
      expect(r.code).toBe(0);
      expect(urls(r.calls).filter((u) => u.endsWith('/gameinprogress'))).toHaveLength(1);
    });

    it('honours BGA_PROFILE', () => {
      const r = run('BGA_PROFILE=other; bga_tables >/dev/null');
      expect(r.code).toBe(0);
      expect(r.calls.every((c) => c.includes('-p other'))).toBe(true);
    });

    it('exports the signed-in user id', () => {
      const r = run('bga_init && printf "%s" "$BGA_USER_ID"');
      expect(r.code).toBe(0);
      expect(r.stdout).toBe(USER_ID);
    });

    it('returns 5 with a sign-in hint when the page carries no token', () => {
      put('page', SIGNED_OUT_PAGE);
      const r = run('bga_tables');
      expect(r.code).toBe(5);
      expect(r.stderr).toMatch(/sign in/i);
      expect(urls(r.calls)).toEqual([`${ORIGIN}/gameinprogress`]);
    });

    it('returns 2 when the bridge is down', () => {
      put('page.exit', '2');
      put('page', '');
      const r = run('bga_tables');
      expect(r.code).toBe(2);
      // fpx health never connects to the bridge (it always reports role null): fpx pair makes a real round trip.
      expect(r.stderr).toMatch(/fpx pair -p bga/);
    });

    it('re-reads the token once when BGA refuses it, then succeeds', () => {
      put('tables.1', JSON.stringify({ status: '0', error: 'Invalid request token' }));
      const r = run('bga_tables');
      expect(r.code).toBe(0);
      expect(JSON.parse(r.stdout).status).toBe(1);
      expect(urls(r.calls).filter((u) => u.endsWith('/gameinprogress'))).toHaveLength(2);
    });

    it('returns 5 when the answer is still an HTML page after one re-read', () => {
      put('tables', '<html><body>Log in</body></html>');
      const r = run('bga_tables');
      expect(r.code).toBe(5);
      expect(urls(r.calls).filter((u) => u.includes('tablemanager'))).toHaveLength(2);
    });

    it('returns 6 with the envelope on stdout when BGA refuses for another reason', () => {
      put('table', JSON.stringify({ status: '0', error: 'This table does not exist' }));
      const r = run(`bga_table ${TABLE_ID}`);
      expect(r.code).toBe(6);
      expect(JSON.parse(r.stdout).error).toBe('This table does not exist');
      expect(r.stderr).toContain('This table does not exist');
    });

    it('a game refusal that mentions tokens is not a stale request token: 6, sent once, no re-read', () => {
      put('table', JSON.stringify({ status: '0', error: 'You do not have enough tokens to do this' }));
      const r = run(`bga_table ${TABLE_ID}`);
      expect(r.code).toBe(6);
      expect(r.stderr).toContain('You do not have enough tokens to do this');
      expect(urls(r.calls).filter((u) => u.endsWith('/gameinprogress'))).toHaveLength(1);
      expect(urls(r.calls).filter((u) => u.includes('/table/table/'))).toHaveLength(1);
    });

    it('BGA\'s stale-token code 806 re-reads the token once even without the word "token"', () => {
      put('tables.1', JSON.stringify({ status: '0', code: 806, error: 'Please reload the page' }));
      const r = run('bga_tables');
      expect(r.code).toBe(0);
      expect(urls(r.calls).filter((u) => u.endsWith('/gameinprogress'))).toHaveLength(2);
    });

    it('returns 4 with the body when BGA answers non-2xx', () => {
      put('table.exit', '4');
      put('table', 'Bad gateway');
      const r = run(`bga_table ${TABLE_ID}`);
      expect(r.code).toBe(4);
      expect(r.stdout).toContain('Bad gateway');
    });

    it('reads one table', () => {
      const r = run(`bga_table ${TABLE_ID}`);
      expect(r.code).toBe(0);
      expect(urls(r.calls)).toContain(`${ORIGIN}/table/table/tableinfos.html?id=${TABLE_ID}`);
      expect(JSON.parse(r.stdout).data.game_name).toBe('cantstop');
    });

    it('usage errors return 1 without calling fpx', () => {
      for (const cmd of ['bga_table', 'bga_gamedatas', 'bga_history', 'bga_get', 'bga_move', 'bga_table abc', 'bga_move 1 "../x"']) {
        const r = run(cmd);
        expect(r.code, cmd).toBe(1);
      }
      expect(existsSync(join(dir, 'calls.log'))).toBe(false);
    });

    it('resolves the game server and game from the table record for gamedatas', () => {
      const r = run(`bga_gamedatas ${TABLE_ID}`);
      expect(r.code).toBe(0);
      expect(urls(r.calls)).toContain(`${ORIGIN}/1/cantstop/cantstop/gamedatas.html?table=${TABLE_ID}`);
      expect(JSON.parse(r.stdout).data.data.gamestate.id).toBe(3);
    });

    it('reads the history from 0 by default', () => {
      const r = run(`bga_history ${TABLE_ID}`);
      expect(r.code).toBe(0);
      expect(urls(r.calls)).toContain(
        `${ORIGIN}/1/cantstop/cantstop/notificationHistory.html?table=${TABLE_ID}&from=0&privateinc=1&history=1`,
      );
      expect(JSON.parse(r.stdout).data.data).toHaveLength(4);
    });

    it('bga_move previews without sending: ranked flag, state and whether the state lists the action', () => {
      const r = run(`bga_move ${TABLE_ID} actContinueChoice continue=true`);
      expect(r.code).toBe(0);
      expect(urls(r.calls).some((u) => u.includes('actContinueChoice'))).toBe(false);
      const p = JSON.parse(r.stdout);
      expect(p).toMatchObject({
        sent: false,
        table_id: TABLE_ID,
        game: 'cantstop',
        ranked: true,
        state: 'continueChoice',
        active_player: USER_ID,
        action: 'actContinueChoice',
        action_listed: true,
        request: `/1/cantstop/cantstop/actContinueChoice.html?continue=true&table=${TABLE_ID}&noerrortracking=true`,
      });
      expect(r.stderr).toMatch(/RANKED/);
    });

    it('bga_move preview says unranked and flags an action the state does not list', () => {
      put('table', ok(tableRecord({ unranked: '1' })));
      const r = run(`bga_move ${TABLE_ID} actDiceChoice combo_id=0 combo_side=1`);
      expect(r.code).toBe(0);
      const p = JSON.parse(r.stdout);
      expect(p.ranked).toBe(false);
      expect(p.action_listed).toBe(false);
      expect(r.stderr).not.toMatch(/RANKED/);
    });

    it('a Friendly-mode table (option 201 value "1") is unranked even though unranked is "0"', () => {
      // Live 2026-12-01: the single-table read sends 201 as {name: "Game mode", value}.
      put('table', ok(tableRecord({ unranked: '0', options: { '201': { name: 'Game mode', value: '1' } } })));
      const r = run(`bga_move ${TABLE_ID} actContinueChoice continue=false`);
      expect(r.code).toBe(0);
      expect(JSON.parse(r.stdout).ranked).toBe(false);
      expect(r.stderr).not.toMatch(/RANKED/);
    });

    it('bga_move --send sends the action with encoded args, a uuid v4 lock, the table and noerrortracking', () => {
      const r = run(`bga_move --send ${TABLE_ID} actPick 'ids[]=3' 'ids[]=4' 'note=a b&c'`);
      expect(r.code).toBe(0);
      const action = urls(r.calls).find((u) => u.includes('actPick'))!;
      expect(action).toMatch(
        new RegExp(
          `^${ORIGIN}/1/cantstop/cantstop/actPick\\.html\\?ids%5B%5D=3&ids%5B%5D=4&note=a%20b%26c` +
            `&lock=[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}&table=${TABLE_ID}&noerrortracking=true$`,
        ),
      );
      expect(r.calls.find((c) => c.includes('actPick'))).toContain(`-H X-Request-Token: ${TOKEN}`);
      expect(JSON.parse(r.stdout).status).toBe(1);
    });

    it('bga_move --send failing at the bridge warns to re-read before resending', () => {
      put('action.exit', '2');
      put('action', '');
      const r = run(`bga_move --send ${TABLE_ID} actFailConfirm`);
      expect(r.code).toBe(2);
      expect(r.stderr).toMatch(/re-read/i);
      expect(urls(r.calls).filter((u) => u.includes('actFailConfirm'))).toHaveLength(1);
    });

    it('bga_move --send never retries a refused move', () => {
      put('action', JSON.stringify({ status: '0', error: 'Invalid request token' }));
      const r = run(`bga_move --send ${TABLE_ID} actFailConfirm`);
      expect(r.code).toBe(5);
      expect(urls(r.calls).filter((u) => u.includes('actFailConfirm'))).toHaveLength(1);
    });
  });
}
