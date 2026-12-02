import { toolAnnotations } from '@chrischall/mcp-utils';
import { z } from 'zod';

/** A BGA table id (the number in `?table=` of a game page). */
export const tableIdArg = z.coerce
  .number()
  .int()
  .positive()
  .describe('The BGA table id — the number after "table=" in the game page URL, or an id from bga_list_tables.');

/** A tool that only reads Board Game Arena, through the user's browser session. */
export const readAnnotations = (title: string) =>
  toolAnnotations({ title, readOnly: true, idempotent: true, openWorld: true });
