import { describe, expect, it } from 'vitest';
import { readCredentials } from '../src/transport-select.js';

describe('readCredentials (direct sign-in is the default; the bridge is the fallback)', () => {
  it('both set: direct sign-in', () => {
    expect(readCredentials({ BGA_USERNAME: ' player.one ', BGA_PASSWORD: 'pw' })).toEqual({ username: 'player.one', password: 'pw' });
  });

  it('neither set: undefined, so the bridge is used, without a warning', () => {
    const warned: string[] = [];
    expect(readCredentials({}, (m) => warned.push(m))).toBeUndefined();
    expect(warned).toEqual([]);
  });

  it('an .mcpb install passes an unset field as its literal placeholder: treated as unset', () => {
    expect(
      readCredentials({ BGA_USERNAME: '${user_config.bga_username}', BGA_PASSWORD: '${user_config.bga_password}' }),
    ).toBeUndefined();
    expect(readCredentials({ BGA_USERNAME: '', BGA_PASSWORD: '' })).toBeUndefined();
  });

  it('only one of the two set: falls back to the bridge and says which one is missing', () => {
    const warned: string[] = [];
    expect(readCredentials({ BGA_USERNAME: 'player.one' }, (m) => warned.push(m))).toBeUndefined();
    expect(warned.join(' ')).toContain('BGA_PASSWORD');
    expect(warned.join(' ')).not.toContain('player.one');
  });
});
