import { describe, expect, it } from 'vitest';
import { asRec, int, phpAssoc, str } from '../src/records.js';
import { phpAssoc as clientPhpAssoc } from '../src/client.js';
import { asRec as sdkAsRec } from '../src/plugin-sdk.js';

describe('shared record readers', () => {
  it('asRec keeps objects and turns lists and scalars into {}', () => {
    expect(asRec({ a: 1 })).toEqual({ a: 1 });
    expect(asRec([1])).toEqual({});
    expect(asRec(null)).toEqual({});
    expect(asRec('x')).toEqual({});
  });
  it('str and int read PHP numbers sent as strings', () => {
    expect(str(7)).toBe('7');
    expect(str('7')).toBe('7');
    expect(str(NaN)).toBeUndefined();
    expect(int('-3')).toBe(-3);
    expect(int(' 4 ')).toBe(4);
    expect(int('4.5')).toBeUndefined();
    expect(int(2.5)).toBeUndefined();
  });
  it('phpAssoc turns a PHP list-map into an object', () => {
    expect(phpAssoc(['8', '9'])).toEqual({ 0: '8', 1: '9' });
    expect(phpAssoc([])).toEqual({});
    expect(phpAssoc({ x: 1 })).toEqual({ x: 1 });
    expect(phpAssoc(3)).toEqual({});
  });
  it('the old import paths still serve the same helpers', () => {
    expect(clientPhpAssoc).toBe(phpAssoc);
    expect(sdkAsRec).toBe(asRec);
  });
});
