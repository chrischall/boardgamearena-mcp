/**
 * Context-group hints, published on each tool as `_meta.mint` (mcp-host's
 * `mintHintSchema`, spec 2026-11-03 D4). Inert data: a host that does not read
 * them sees an extra `_meta` key and nothing else. The shape is fixed by the
 * host's contract, so it is restated here rather than imported.
 *
 * Every tool is in the `work` group, like the fleet's other game MCP
 * (warapp-mcp). One read is canonical: `bga_list_tables` answers what's new
 * (which of my games are waiting on me) and offers `view: 'brief'`. No
 * subject: tables are not a stable listable set of a person's subjects.
 */
export type MintIntent =
  | 'whats-new' | 'whats-due' | 'whats-on' | 'lookup' | 'turn-on-off' | 'send' | 'change' | 'other';

export interface MintHint {
  domain: 'work';
  intent: MintIntent;
  canonical?: true;
  /** Words a person says — lowercase, at most 8, each at most 40 chars. */
  aliases?: string[];
}

/** `_meta` for a BGA tool. */
export function bgaMeta(intent: MintIntent, extra: Omit<MintHint, 'domain' | 'intent'> = {}): { mint: MintHint } {
  return { mint: { domain: 'work', intent, ...extra } };
}

/** `_meta` for a plain read that answers a lookup. */
export const LOOKUP = bgaMeta('lookup');
