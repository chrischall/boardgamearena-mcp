// Pickomino's position, rebuilt from the game's operation log.
//
// BGA's Pickomino keeps no board in gamedatas: it sends `op`, a map of
// {op_id, op_op, op_args} that its client replays. The formats below were read
// from the game's client bundle and checked against a live hot-seat game
// (docs/recon/pickomino-ops.json, 2026-12-01). Every op_args starts with "0,".
//
//   PLAYER   <id>,<seat no>,<name>,…    a seat (seats are numbered from 1)
//   START    0,<seat no>                that seat's turn begins
//   DADI     0,<face>,<face>,…          a roll of the remaining dice (6 = worm)
//   PRESI    0,<slot>,<face>…,<sum>,<face>   dice of one face kept (one entry per die)
//   SHOW     0,<seat>,<tile>,<from>     a tile goes on a seat's stack; <from> is the grill
//                                       tile (21-36), or the seat number it was stolen from
//   SHOW     0,<tile>,<tile>,-<seat>    a bust: the seat's top tile goes back on the grill
//   SHOW     0,<pos>,<value>            display only (a grill spot or a stack top); 0 = empty.
//                                       A grill spot set to 0 means the tile left the grill.
//   HIDELAST 0,0                        a bust: the highest grill tile is turned over (out)
//   FAILED   0                          a bust (the server ends the turn itself)
//   NUMTESS  0,<seat no>,<count>        stack sizes (not needed: stacks are tracked)
//
// `lastop` — what every Pickomino action sends — is the highest op_id.

export interface PickominoSeat {
  id: string;
  no: number;
}

export interface PickominoPosition {
  seats: PickominoSeat[];
  /** The seat number whose turn it is (from the last START). */
  active_seat?: number;
  /** Tiles face-up on the grill, ascending. */
  grill: number[];
  /** Each seat's stack, bottom first, by player id. */
  stacks: Record<string, number[]>;
  /** Each seat's top tile, by player id (seats with an empty stack are absent). */
  tops: Record<string, number>;
  /** Dice kept this turn, by face. */
  kept: number[];
  /** The roll waiting for a keep, if the last dice op this turn was a roll. */
  roll?: number[];
  /** The highest op_id: the `lastop` to send. */
  lastop?: number;
}

interface Op {
  id: number;
  op: string;
  args: string[];
}

function readOps(gd: Record<string, unknown>): Op[] {
  const raw = gd.op;
  if (!raw || typeof raw !== 'object') return [];
  return Object.values(raw as Record<string, unknown>)
    .map((o) => {
      const r = (o ?? {}) as Record<string, unknown>;
      return { id: Number(r.op_id), op: String(r.op_op ?? ''), args: String(r.op_args ?? '').split(',') };
    })
    .filter((o) => Number.isInteger(o.id))
    .sort((a, b) => a.id - b.id);
}

const num = (s: string | undefined) => Number(s);

export function pickominoPosition(gd: Record<string, unknown>): PickominoPosition {
  const ops = readOps(gd);
  const seats: PickominoSeat[] = [];
  const idOf = (no: number) => seats.find((s) => s.no === no)?.id;
  const grill = new Set(Array.from({ length: 16 }, (_, i) => 21 + i));
  const stacks: Record<string, number[]> = {};
  let active: number | undefined;
  let kept: number[] = [];
  let roll: number[] | undefined;

  for (const o of ops) {
    const a = o.args;
    switch (o.op) {
      case 'PLAYER': {
        const id = a[0]!;
        seats.push({ id, no: num(a[1]) });
        stacks[id] ??= [];
        break;
      }
      case 'START':
        active = num(a[1]);
        kept = [];
        roll = undefined;
        break;
      case 'DADI':
        roll = a.slice(1).map(num);
        break;
      case 'PRESI':
        // 0,<slot>,<face per die kept>…,<running sum>,<face>
        kept = [...kept, ...a.slice(2, -2).map(num)];
        roll = undefined;
        break;
      case 'SHOW': {
        const pos = num(a[1]);
        if (a.length >= 4) {
          const tile = num(a[2]);
          const from = num(a[3]);
          if (pos > 20) {
            // A bust: the tile goes back on the grill from seat -from.
            const owner = from < 0 ? idOf(-from) : undefined;
            if (owner) stacks[owner]?.pop();
            grill.add(tile);
          } else {
            const to = idOf(pos);
            if (from > 20) {
              grill.delete(tile);
            } else {
              // A steal: <from> is the owner's seat number.
              const owner = idOf(Math.abs(from));
              if (owner) stacks[owner]?.pop();
            }
            if (to) (stacks[to] ??= []).push(tile);
          }
        } else if (pos > 20 && num(a[2]) === 0) {
          grill.delete(pos);
        }
        break;
      }
      case 'HIDELAST': {
        const hi = Math.max(...grill);
        if (Number.isFinite(hi)) grill.delete(hi);
        break;
      }
      default:
        break;
    }
  }

  const tops: Record<string, number> = {};
  for (const [id, s] of Object.entries(stacks)) {
    const t = s.at(-1);
    if (t !== undefined) tops[id] = t;
  }
  const last = ops.at(-1)?.id;
  return {
    seats,
    ...(active !== undefined ? { active_seat: active } : {}),
    grill: [...grill].sort((x, y) => x - y),
    stacks,
    tops,
    kept,
    roll,
    ...(last !== undefined ? { lastop: last } : {}),
  };
}

/** The highest op_id in a Pickomino gamedatas `op` log: the `lastop` BGA's client would send. */
export function latestOp(gd: Record<string, unknown>): number | undefined {
  const op = gd.op;
  if (!op || typeof op !== 'object') return undefined;
  const ids = Object.values(op as Record<string, unknown>)
    .map((o) => Number((o as { op_id?: unknown })?.op_id))
    .filter((n) => Number.isInteger(n));
  return ids.length > 0 ? Math.max(...ids) : undefined;
}
