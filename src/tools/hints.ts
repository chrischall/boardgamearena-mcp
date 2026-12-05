/**
 * Context-group hints, published on each tool as `_meta.mint` (mcp-host's
 * context-groups contract; the shape lives in `@chrischall/mcp-utils/mint`).
 *
 * Every tool is in the `work` group, like the fleet's other game MCP
 * (warapp-mcp). One read is canonical: `bga_list_tables` answers what's new
 * (which of my games are waiting on me) and offers `view: 'brief'`. No
 * subject: tables are not a stable listable set of a person's subjects.
 */
import { mintMeta } from '@chrischall/mcp-utils/mint';

/** `_meta` for a BGA tool. */
export const bgaMeta = mintMeta('work');

/** `_meta` for a plain read that answers a lookup. */
export const LOOKUP = bgaMeta('lookup');
