import { afterEach, describe, expect, it } from 'vitest';
import { parseToolResult } from '@chrischall/mcp-utils/test';
import { harnessFor, ok } from './helpers.js';
import { TABLE_ID, frameworkGamedatas, tableRecord } from './fixtures.js';

// Synthetic tables and players only. No call here reaches Board Game Arena.

const TABLE_PATH = '/table/table/tableinfos.html';
const GAMEDATAS = '/1/cantstop/cantstop/gamedatas.html';
const ACT = (a: string) => `/1/cantstop/cantstop/${a}.html`;

let h: Awaited<ReturnType<typeof harnessFor>> | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

interface Preview {
  status: string;
  confirmToken: string;
  preview: Record<string, unknown>;
}

const gd = frameworkGamedatas({ stateName: 'diceChoice', possibleactions: ['actDiceChoice'] });

function routes(rec = tableRecord()) {
  return { [TABLE_PATH]: ok(rec), [GAMEDATAS]: ok({ data: gd }), [ACT('actDiceChoice')]: ok(null), [ACT('someAction')]: ok(null) };
}

const sent = (t: { apiCalls: Array<{ path: string }> }) => t.apiCalls.filter((c) => /\/(actDiceChoice|someAction)\.html/.test(c.path));

describe('bga_perform_action', () => {
  const args = { table_id: TABLE_ID, action: 'actDiceChoice', args: { combo_id: 1, combo_side: 0 } };

  it('previews the action and its args at whatever game the table plays, then sends it with lock/table', async () => {
    h = await harnessFor(routes());
    const first = parseToolResult<Preview>(await h.harness.callTool('bga_perform_action', args));
    expect(first.status).toBe('confirmation-required');
    const shown = JSON.stringify(first.preview);
    expect(shown).toContain('actDiceChoice');
    expect(shown).toContain('"listed_in_possibleactions":true');
    expect(shown).toContain('"ranked":false');
    expect(sent(h.transport)).toEqual([]);
    const res = await h.harness.callTool('bga_perform_action', { ...args, confirmToken: first.confirmToken });
    expect(res.isError).toBeFalsy();
    const s = sent(h.transport);
    expect(s).toHaveLength(1);
    const [path, qs] = s[0]!.path.split('?');
    expect(path).toBe(ACT('actDiceChoice'));
    expect([...new URLSearchParams(qs).keys()]).toEqual(['combo_id', 'combo_side', 'lock', 'table', 'noerrortracking']);
  });

  it('serializes booleans as true/false and arrays as key[]', async () => {
    h = await harnessFor(routes());
    const a = { table_id: TABLE_ID, action: 'someAction', args: { flag: false, ids: [3, 4] } };
    const first = parseToolResult<Preview>(await h.harness.callTool('bga_perform_action', a));
    expect(JSON.stringify(first.preview)).toContain('"listed_in_possibleactions":false');
    await h.harness.callTool('bga_perform_action', { ...a, confirmToken: first.confirmToken });
    const q = new URLSearchParams(sent(h.transport)[0]!.path.split('?')[1]);
    expect(q.get('flag')).toBe('false');
    expect(q.getAll('ids[]')).toEqual(['3', '4']);
  });

  it('refuses an action name or arg key that is not a plain identifier, and the reserved keys', async () => {
    h = await harnessFor(routes());
    for (const bad of [
      { ...args, action: '../evil' },
      { ...args, action: 'a.html?x=1' },
      { ...args, args: { lock: 'x' } },
      { ...args, args: { table: 1 } },
      { ...args, args: { noerrortracking: true } },
      { ...args, args: { 'a b': 1 } },
    ]) {
      const res = await h.harness.callTool('bga_perform_action', bad);
      expect(res.isError, JSON.stringify(bad)).toBe(true);
    }
    expect(sent(h.transport)).toEqual([]);
  });

  it('the description warns about ranked play and that the action shape is not yet live-verified', async () => {
    h = await harnessFor({});
    const tool = (await h.harness.client.listTools()).tools.find((x) => x.name === 'bga_perform_action')!;
    expect(tool.description).toMatch(/RANKED/);
    expect(tool.description).toMatch(/unranked/);
    expect(tool.description).toMatch(/NOT yet live-verified/);
  });
});

describe('bga_perform_action at a game this MCP knows (its plugin, src/plugins/)', () => {
  it('shows the action\'s known arguments and drops the caveat for a live-verified action', async () => {
    h = await harnessFor(routes());
    const first = parseToolResult<Preview>(
      await h.harness.callTool('bga_perform_action', { table_id: TABLE_ID, action: 'actDiceChoice', args: { combo_id: 1, combo_side: 0 } }),
    );
    expect(first.preview.known_action).toMatchObject({ verified: true, typed_tool: 'bga_cantstop_choose_dice' });
    expect(first.preview.caveat).toBeUndefined();
  });

  it('refuses an action of the game that is missing a known argument', async () => {
    h = await harnessFor(routes());
    const res = await h.harness.callTool('bga_perform_action', { table_id: TABLE_ID, action: 'actDiceChoice', args: { combo_id: 1 } });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toMatch(/combo_side/);
    expect(sent(h.transport)).toEqual([]);
  });

  it('an action the game plugin does not list is still sent, with the caveat', async () => {
    h = await harnessFor(routes());
    const first = parseToolResult<Preview>(
      await h.harness.callTool('bga_perform_action', { table_id: TABLE_ID, action: 'someAction', args: {} }),
    );
    expect(first.preview.known_action).toBeUndefined();
    expect(first.preview.caveat).toBeDefined();
  });

  it('fills in the arguments the game needs from the table (Pickomino lastop)', async () => {
    const pgd = { ...frameworkGamedatas({ stateName: 'playerTurn', possibleactions: ['RollDice'] }), op: { 1: { op_id: '41' }, 2: { op_id: '42' } } };
    h = await harnessFor({
      [TABLE_PATH]: ok(tableRecord({ game_name: 'pickomino', game_id: '2437' })),
      '/1/pickomino/pickomino/gamedatas.html': ok({ data: pgd }),
      '/1/pickomino/pickomino/RollDice.html': ok(null),
    });
    const a = { table_id: TABLE_ID, action: 'RollDice', args: {} };
    const first = parseToolResult<Preview>(await h.harness.callTool('bga_perform_action', a));
    await h.harness.callTool('bga_perform_action', { ...a, confirmToken: first.confirmToken });
    const call = h.transport.apiCalls.find((c) => c.path.includes('/RollDice.html'))!;
    expect(new URLSearchParams(call.path.split('?')[1]).get('lastop')).toBe('42');
  });
});
