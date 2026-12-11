import { existsSync, readFileSync } from 'node:fs';
import { CONFIRM_FLOW_SENTENCE } from '@chrischall/mcp-utils';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RANKED_WARNING } from '../src/view.js';
import { harnessFor } from './helpers.js';

/**
 * The repo's documentation and the tool surface it describes stay in step:
 * README lists every registered tool and carries the ranked-play warning;
 * CLAUDE.md holds repo-only facts (never a copy of the owner's global rules);
 * docs/BGA-API.md documents every endpoint and move action the server sends.
 * Plus the owner's description rule (2026-12-01): every advisor, game-state and
 * move tool carries the ranked-play warning, and every move states the confirm flow.
 */
const path = (p: string) => new URL(p, import.meta.url);
const text = (p: string) => readFileSync(path(p), 'utf8');

interface Tool {
  name: string;
  description?: string;
  annotations?: { title?: string; readOnlyHint?: boolean };
}
let tools: Tool[];
let h: Awaited<ReturnType<typeof harnessFor>>;
beforeAll(async () => {
  h = await harnessFor();
  tools = (await h.harness.client.listTools()).tools as Tool[];
});
afterAll(async () => {
  await h?.harness.close();
});

/** Every action name a typed move tool sends (src/tools/*). */
const MOVE_ACTIONS = [
  'actDiceChoice',
  'actContinueChoice',
  'actFailConfirm',
  'RollDice',
  'getadie',
  'getatile',
  'placeAuction',
  'passAuction',
  'placeSpeedCard',
  'moveCar',
  'declineMovement',
  'keepPower',
  'jokerColorchosen',
  'betColorchosen',
  'colorToRemoveChosen',
  'movementOrderChosen',
];

describe('README.md', () => {
  it('lists every registered tool', () => {
    const readme = text('../README.md');
    expect(tools.map((t) => t.name).filter((n) => !readme.includes(`\`${n}\``))).toEqual([]);
  });

  it('warns about ranked play and recommends friendly / unranked tables', () => {
    const readme = text('../README.md');
    expect(readme).toMatch(/RANKED/);
    expect(readme).toMatch(/friendly \/ unranked/);
  });

  it('covers setup (bridge, pairing, the port knob) and links the wire reference', () => {
    const readme = text('../README.md');
    expect(readme).toMatch(/ContextMint Bridge/);
    expect(readme).toMatch(/bga_healthcheck/);
    expect(readme).toMatch(/pair code/);
    expect(readme).toMatch(/BGA_WS_PORT/);
    expect(readme).toContain('docs/BGA-API.md');
    expect(readme).toContain('skills/boardgamearena-fpx');
  });
});

describe('CLAUDE.md', () => {
  it('exists and carries only repo facts, not copies of the global rules', () => {
    expect(existsSync(path('../CLAUDE.md'))).toBe(true);
    const md = text('../CLAUDE.md');
    expect(md).toMatch(/^# CLAUDE\.md — boardgamearena-mcp/);
    for (const copied of [/ready-to-merge/, /release-ready/, /auto-review-followup/, /fleet-wide convention/i]) {
      expect(md).not.toMatch(copied);
    }
  });
});

describe('docs/BGA-API.md', () => {
  it('documents the session token, envelope and every endpoint the server reads', () => {
    const api = text('../docs/BGA-API.md');
    for (const s of [
      'X-Request-Token',
      'requestToken',
      'tablemanager/tablemanager/tableinfos.html',
      'table/table/tableinfos.html',
      'gamedatas.html',
      'notificationHistory.html',
      'noerrortracking=true',
      'lock=',
      'table/table/say.html',
      'table/table/say_private.html',
      'table/table/chatHistory.html',
    ]) {
      expect(api, s).toContain(s);
    }
  });

  it('documents every move action a typed tool sends, and says which are live-verified', () => {
    const api = text('../docs/BGA-API.md');
    expect(MOVE_ACTIONS.filter((a) => !api.includes(`\`${a}\``))).toEqual([]);
    expect(api).toMatch(/Verified live 2026-12-01/);
    expect(api).toMatch(/from client code only/);
  });
});

describe('tool descriptions', () => {
  it('every tool has a title annotation', () => {
    expect(tools.filter((t) => !t.annotations?.title?.trim()).map((t) => t.name)).toEqual([]);
  });

  it('every advisor, game-state and move tool carries the ranked-play warning', () => {
    const needs = tools.filter(
      (t) => t.annotations?.readOnlyHint === false || /_advise$/.test(t.name) || t.name === 'bga_get_game_state',
    );
    expect(needs.length).toBeGreaterThan(10);
    expect(needs.filter((t) => !t.description?.includes(RANKED_WARNING)).map((t) => t.name)).toEqual([]);
  });

  it('every move tool states the confirm flow', () => {
    const moves = tools.filter((t) => t.annotations?.readOnlyHint === false);
    expect(moves.filter((t) => !t.description?.includes(CONFIRM_FLOW_SENTENCE)).map((t) => t.name)).toEqual([]);
  });
});
