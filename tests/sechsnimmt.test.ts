import { describe, expect, it } from 'vitest';
import {
  SechsnimmtInputError,
  adviseSechsnimmt,
  bullheads,
  cheapestRow,
  placement,
} from '../src/games/sechsnimmt.js';

describe('bullheads', () => {
  it('55 is 7; multiples of 11 are 5, of 10 are 3, of 5 are 2; the rest 1', () => {
    expect([55, 11, 99, 10, 100, 5, 85, 1, 104].map(bullheads)).toEqual([7, 5, 5, 3, 3, 2, 2, 1, 1]);
  });

  it('refuses a card outside 1-104', () => {
    expect(() => bullheads(0)).toThrow(SechsnimmtInputError);
    expect(() => bullheads(105)).toThrow(SechsnimmtInputError);
  });
});

describe('placement', () => {
  const rows = [[12], [23, 30], [69], [78, 80, 81, 82, 90]];

  it('a card goes on the row whose end is the highest below it', () => {
    expect(placement(25, rows)).toEqual({ kind: 'row', row: 1, length: 2 });
    expect(placement(40, rows)).toEqual({ kind: 'row', row: 2, length: 3 });
    expect(placement(75, rows)).toEqual({ kind: 'row', row: 3, length: 2 });
  });

  it('a sixth card takes the row', () => {
    expect(placement(95, rows)).toEqual({ kind: 'sixth', row: 4, heads: 1 + 3 + 1 + 1 + 3 });
  });

  it('a card below every row end must take a row', () => {
    expect(placement(5, rows)).toEqual({ kind: 'low' });
  });
});

describe('cheapestRow', () => {
  it('the row with the fewest bullheads; ties go to the first', () => {
    expect(cheapestRow([[55], [10], [3, 4], [11]])).toEqual({ row: 3, heads: 2 });
    expect(cheapestRow([[1], [2]])).toEqual({ row: 1, heads: 1 });
  });
});

describe('adviseSechsnimmt', () => {
  it('a card that would be the sixth in a row is ranked last-but-certain; a safe card wins', () => {
    const a = adviseSechsnimmt({
      hand: [95, 26],
      rows: [[12], [23], [69], [78, 80, 81, 82, 90]],
      players: 2,
    });
    expect(a.best.card).toBe(26);
    const six = a.cards.find((c) => c.card === 95)!;
    expect(six.take_chance).toBe(1);
    expect(six.expected_heads).toBe(9);
  });

  it('a low card costs the cheapest row', () => {
    const a = adviseSechsnimmt({ hand: [3], rows: [[12, 13], [23], [55], [78]], players: 2 });
    expect(a.cards[0]).toMatchObject({ card: 3, takes: 'low', row: 2, take_chance: 1, expected_heads: 1 });
  });

  it('the chance of being sixth grows with the cards that can land in front of yours', () => {
    // Row 1 has four cards: one opponent card in (24, card) makes yours the sixth.
    const rows = [[20, 21, 22, 24], [40], [60], [80]];
    const near = adviseSechsnimmt({ hand: [25], rows, players: 2 }).cards[0]!;
    const far = adviseSechsnimmt({ hand: [38], rows, players: 2 }).cards[0]!;
    expect(near.take_chance).toBe(0);
    expect(far.take_chance).toBeGreaterThan(0);
    const more = adviseSechsnimmt({ hand: [38], rows, players: 5 }).cards[0]!;
    expect(more.take_chance).toBeGreaterThan(far.take_chance);
  });

  it('cards already seen are not counted as ones an opponent may hold', () => {
    const rows = [[20, 21, 22, 24], [40], [60], [80]];
    const seen = Array.from({ length: 13 }, (_, i) => 25 + i); // 25..37: every card in the gap
    const a = adviseSechsnimmt({ hand: [38], rows, players: 2, seen });
    expect(a.cards[0]!.take_chance).toBe(0);
  });

  it('refuses a hand card that is also on the table, and malformed rows', () => {
    expect(() => adviseSechsnimmt({ hand: [12], rows: [[12], [23], [69], [78]], players: 2 })).toThrow(SechsnimmtInputError);
    expect(() => adviseSechsnimmt({ hand: [5], rows: [[12], [23], [69]], players: 2 })).toThrow(SechsnimmtInputError);
    expect(() => adviseSechsnimmt({ hand: [], rows: [[12], [23], [69], [78]], players: 2 })).toThrow(SechsnimmtInputError);
  });

  it('says in words what to play', () => {
    const a = adviseSechsnimmt({ hand: [26], rows: [[12], [23], [69], [78]], players: 2 });
    expect(a.recommendation).toMatch(/26/);
  });
});
