import { afterEach, describe, expect, it } from 'vitest';
import { parseToolResult } from '@chrischall/mcp-utils/test';
import { harnessFor, ok } from './helpers.js';
import { TABLE_ID, frameworkGamedatas, tableRecord } from './fixtures.js';
import { outline, pickPath, searchCode } from '../src/game-data.js';

// bga_game_data and bga_search_game_code: any game's own data and code, explored generically.
// A synthetic game "racer"; nothing here reaches Board Game Arena.

describe('outline', () => {
  it('summarises a tree: types, sizes, sample keys, short scalars', () => {
    const o = outline({ circuit: 'usa', corners: { 12: { speed: 7, sector: [1, 2, 3] }, 33: { speed: 3, sector: [4] } }, cells: Array.from({ length: 138 }, () => ({ x: 1, y: 2 })) }, 3);
    expect(o).toMatchObject({
      circuit: 'usa',
      corners: { type: 'object', size: 2, keys: ['12', '33'], each: { speed: 7, sector: { type: 'array', size: 3 } } },
      cells: { type: 'array', size: 138, each: { x: 1, y: 2 } },
    });
  });

  it('keeps every field of a record with many named fields (a game\'s top level)', () => {
    const gd = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`field${i}`, i]));
    expect(Object.keys(outline({ ...gd, circuitDatas: { corners: {} } }, 2) as object)).toContain('circuitDatas');
  });

  it('shortens long strings and stops at the depth', () => {
    const o = outline({ a: 'x'.repeat(500), b: { c: { d: { e: 1 } } } }, 2) as Record<string, unknown>;
    expect(String(o.a).length).toBeLessThan(120);
    expect(JSON.stringify(o.b)).not.toContain('"e"');
  });
});

describe('pickPath', () => {
  it('follows dotted keys and list indexes', () => {
    const gd = { circuitDatas: { corners: { 12: { speed: 7 } } }, list: [{ a: 1 }, { a: 2 }] };
    expect(pickPath(gd, 'circuitDatas.corners.12.speed')).toBe(7);
    expect(pickPath(gd, 'list.1.a')).toBe(2);
    expect(pickPath(gd, 'circuitDatas.nope')).toBeUndefined();
  });

  it('follows own properties only, never inherited ones', () => {
    const gd = { circuitDatas: { corners: {} }, list: [1] };
    for (const p of ['constructor', 'toString', '__proto__', 'circuitDatas.hasOwnProperty', 'list.constructor', 'circuitDatas.__proto__']) {
      expect(pickPath(gd, p)).toBeUndefined();
    }
  });
});

describe('searchCode', () => {
  it('finds a term case-insensitively with code around each hit, and counts them all', () => {
    const code = 'a();this.createCorners(this.circuitDatas.corners);b();c();x.distanceToCorner=0;' + 'z'.repeat(300) + 'CORNERS';
    const r = searchCode(code, 'corners', 20, 2);
    expect(r.total).toBe(3);
    expect(r.hits).toHaveLength(2);
    expect(r.hits[0]).toContain('createCorners');
  });
});

const TABLE_PATH = '/table/table/tableinfos.html';
const BASE = 'https://x.boardgamearena.net/data/themereleases/current/games/racer/261007-1450/';
const gd = {
  ...frameworkGamedatas({ stateName: 'planification', possibleactions: ['actPlan'] }),
  circuitDatas: { name: 'USA', corners: { 12: { speed: 7, sector: [1013, 1009] } } },
  constructors: { 0: { pId: 1, gear: 2, engine: { 5: {} } } },
  log: Array.from({ length: 50 }, (_, i) => ({ i, text: 'abcdefgh' })),
};
let h: Awaited<ReturnType<typeof harnessFor>> | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});
const harness = () =>
  harnessFor(
    {
      [TABLE_PATH]: ok(tableRecord({ game_name: 'racer', game_id: '9999' })),
      '/1/racer/racer/gamedatas.html': ok({ data: gd }),
      '/1/racer': { status: 200, body: `<html><script src="${BASE}/modules/js/Game.js"></script></html>` },
    },
    { [`${BASE}modules/js/Game.js`]: 'setup(){this.createCorners(this.circuitDatas.corners)}createCorner(e){t.innerHTML=String(e.speed)}' },
  );

describe('bga_game_data', () => {
  it('outlines the whole game data, then returns a path in full', async () => {
    h = await harness();
    const top = parseToolResult<{ outline: Record<string, unknown> }>(await h.harness.callTool('bga_game_data', { table_id: TABLE_ID }));
    expect(JSON.stringify(top.outline.circuitDatas)).toContain('corners');
    const one = parseToolResult<{ path: string; value: unknown }>(
      await h.harness.callTool('bga_game_data', { table_id: TABLE_ID, path: 'circuitDatas.corners' }),
    );
    expect(one.value).toEqual({ 12: { speed: 7, sector: [1013, 1009] } });
  });

  it('a missing path is an error naming the keys that are there', async () => {
    h = await harness();
    const res = await h.harness.callTool('bga_game_data', { table_id: TABLE_ID, path: 'circuitDatas.curves' });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toContain('corners');
  });

  for (const path of ['constructor', 'toString', '__proto__']) {
    it(`path "${path}" (inherited, not the game's) gets the normal "has no … keys are" error`, async () => {
      h = await harness();
      const res = await h.harness.callTool('bga_game_data', { table_id: TABLE_ID, path });
      expect(res.isError).toBe(true);
      const text = JSON.stringify(res);
      expect(text).toContain(`has no \\"${path}\\"`);
      expect(text).toContain('the keys are');
      expect(text).toContain('circuitDatas');
    });
  }

  it('a value too big to return whole comes back as its outline', async () => {
    h = await harness();
    const r = parseToolResult<{ truncated?: boolean; outline?: unknown }>(
      await h.harness.callTool('bga_game_data', { table_id: TABLE_ID, path: 'log', max_chars: 200 }),
    );
    expect(r.truncated).toBe(true);
    expect(r.outline).toBeDefined();
  });
});

describe('bga_search_game_code', () => {
  it('shows how the game\'s code uses a field', async () => {
    h = await harness();
    const r = parseToolResult<{ total: number; hits: string[] }>(await h.harness.callTool('bga_search_game_code', { table_id: TABLE_ID, query: 'corner' }));
    expect(r.total).toBe(3);
    expect(r.hits.join(' ')).toContain('e.speed');
  });
});
