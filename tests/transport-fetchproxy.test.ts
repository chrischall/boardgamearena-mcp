import { describe, expect, it, vi } from 'vitest';

// Capture what the transport asks the shared factory for, and hand back a fake
// inner transport.
const made: { opts?: Record<string, unknown>; fetch: ReturnType<typeof vi.fn> } = { fetch: vi.fn() };
vi.mock('@chrischall/mcp-utils/fetchproxy', async (importOriginal) => {
  const real = await importOriginal<typeof import('@chrischall/mcp-utils/fetchproxy')>();
  return {
    ...real,
    createFetchproxyTransport: (opts: Record<string, unknown>) => {
      made.opts = opts;
      return { fetch: made.fetch };
    },
  };
});

const { FetchproxyTransport } = await import('../src/transport-fetchproxy.js');

describe('FetchproxyTransport', () => {
  it('pairs for boardgamearena.com only, fetch capability only, leaving the port to fetchproxy when unset', () => {
    new FetchproxyTransport({ version: '0.0.0' });
    // No port of ours: @fetchproxy/server applies FETCHPROXY_WS_PORT ?? 37149 itself, so a literal
    // 37149 here would silently defeat FETCHPROXY_WS_PORT.
    expect(made.opts).not.toHaveProperty('port');
    expect(made.opts).toMatchObject({
      serverName: 'boardgamearena-mcp',
      version: '0.0.0',
      domains: ['boardgamearena.com'],
      capabilities: ['fetch'],
    });
    // Apex-served: no default subdomain.
    expect(made.opts).not.toHaveProperty('defaultSubdomain');
    // No cookie / storage scopes: the session stays in the browser.
    expect(made.opts).not.toHaveProperty('cookieKeys');
  });

  it('honours a port override', () => {
    new FetchproxyTransport({ version: '0.0.0', port: 41_777 });
    expect(made.opts!.port).toBe(41_777);
  });

  it('round-trips a request through the bridge and returns status, body and final url', async () => {
    const t = new FetchproxyTransport({ version: '0.0.0' });
    made.fetch.mockResolvedValue({ status: 200, body: '{"status":1}', url: 'https://boardgamearena.com/a.html' });
    const res = await t.fetch({ path: '/a.html', method: 'GET', headers: { 'X-Request-Token': 't' } });
    expect(made.fetch).toHaveBeenCalledWith({ method: 'GET', path: '/a.html', headers: { 'X-Request-Token': 't' } });
    expect(res).toEqual({ status: 200, body: '{"status":1}', url: 'https://boardgamearena.com/a.html' });
  });
});
