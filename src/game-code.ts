// Reading a game's own BGA client code, to learn how it calls its actions.
//
// Every BGA game ships its client as public JavaScript under
// https://x.boardgamearena.net/data/themereleases/current/games/<game>/<version>/:
// either `<game>.js` or, in newer games, ES modules from `modules/js/Game.js`.
// The game page (`/<gameserver>/<game>?table=<id>`) names the version folder.
//
// Whatever wrapper a game uses (ajaxcall on "<action>.html", bgaPerformAction,
// bga.actions.performAction, its own helper), the action name appears in the
// code as a string, usually followed by the argument object. findActionCalls
// finds those places by the names the game's own state machine lists in
// `possibleactions`, and reads the argument keys off the object. Values are
// not interpreted: the surrounding code (the snippet) shows where each comes
// from — a card's id or its number, a JSON-encoded list, and so on.

const GAME = /^[a-z0-9_]{1,64}$/;
const VERSION = /^\d{6}-\d{4}$/;

/** The version folder of the game's client code, read from the game page. */
export function codeVersionOf(html: string, game: string): string | undefined {
  if (!GAME.test(game)) return undefined;
  const m = new RegExp(`themereleases/current/games/${game}/(\\d{6}-\\d{4})/`).exec(html);
  return m?.[1];
}

/** The code files to try, in order: the ES-module entry when the page names one, then `<game>.js`. */
export function codeFilesOf(html: string, game: string): string[] {
  if (!GAME.test(game)) return [];
  const files: string[] = [];
  if (new RegExp(`themereleases/current/games/${game}/\\d{6}-\\d{4}/+modules/js/Game\\.js`).test(html)) {
    files.push('modules/js/Game.js');
  }
  files.push(`${game}.js`);
  return files;
}

/** The public URL of one of a game's code files. */
export function codeUrl(game: string, version: string, file: string): string {
  if (!GAME.test(game) || !VERSION.test(version) || !/^(?:[\w-]+\/)*[\w.-]+\.js$/.test(file) || file.includes('..')) {
    throw new Error(`Not a BGA game code file: ${game}/${version}/${file}`);
  }
  return `https://x.boardgamearena.net/data/themereleases/current/games/${game}/${version}/${file}`;
}

export interface ActionArg {
  name: string;
  /** The value is passed through JSON.stringify: send it as a JSON string. */
  json?: true;
}

export interface ActionCall {
  /** The top-level keys of the argument object at this call (the framework's `lock` left out). */
  args: ActionArg[];
  /** The code around the call. */
  snippet: string;
  /**
   * When the call sits in a method that takes parameters (`react(e,t){…performAction("actReact",{symbol:e…})}`),
   * the values come from whoever calls that method: its name, parameters and call sites.
   */
  via?: { method: string; params: string[]; callers: string[] };
}

const FRAMEWORK_ARGS = new Set(['lock']);

/** The text of a balanced `{…}` starting at `open`, honouring strings; undefined when unbalanced. */
function balancedObject(code: string, open: number): string | undefined {
  let depth = 0;
  let quote: string | undefined;
  for (let i = open; i < code.length && i < open + 20_000; i++) {
    const c = code[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = undefined;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{' || c === '[' || c === '(') depth++;
    else if (c === '}' || c === ']' || c === ')') {
      depth--;
      if (depth === 0) return code.slice(open, i + 1);
    }
  }
  return undefined;
}

/** The top-level `key: value` pairs of an object literal's text. */
function topLevelKeys(obj: string): ActionArg[] {
  const out: ActionArg[] = [];
  let depth = 0;
  let quote: string | undefined;
  let start = 1;
  const entries: string[] = [];
  for (let i = 0; i < obj.length; i++) {
    const c = obj[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = undefined;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{' || c === '[' || c === '(') depth++;
    else if (c === '}' || c === ']' || c === ')') {
      depth--;
      if (depth === 0) entries.push(obj.slice(start, i));
    } else if (c === ',' && depth === 1) {
      entries.push(obj.slice(start, i));
      start = i + 1;
    }
  }
  for (const e of entries) {
    const m = /^\s*(?:["']([\w$]+)["']|([A-Za-z_$][\w$]*))\s*:([\s\S]*)$/.exec(e);
    if (!m) continue;
    const name = (m[1] ?? m[2])!;
    if (FRAMEWORK_ARGS.has(name)) continue;
    out.push({ name, ...(/^\s*JSON\.stringify\(/.test(m[3]!) ? { json: true as const } : {}) });
  }
  return out;
}

const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'with']);

/** The method (`name(a,b){`) whose body contains `at`, looking back at most 3000 characters. */
function enclosingMethod(code: string, at: number): { method: string; params: string[]; open: number } | undefined {
  const from = Math.max(0, at - 3000);
  const re = /([A-Za-z_$][\w$]*)\(([\w$,\s]*)\)\s*\{/g;
  re.lastIndex = from;
  let best: { method: string; params: string[]; open: number } | undefined;
  for (let m = re.exec(code); m && m.index < at; m = re.exec(code)) {
    if (KEYWORDS.has(m[1]!)) continue;
    const open = m.index + m[0].length - 1;
    // Still inside its body at `at`?
    const body = balancedObject(code, open);
    if (body !== undefined && open + body.length <= at) continue;
    best = { method: m[1]!, params: m[2]!.split(',').map((x) => x.trim()).filter(Boolean), open };
  }
  return best;
}

/** Where `method` is called (`.method(`), not where it is defined; up to `max` snippets. */
function callersOf(code: string, method: string, context: number, max = 3): string[] {
  const re = new RegExp(`\\.${method.replace(/\$/g, '\\$')}\\(`, 'g');
  const out: string[] = [];
  for (let m = re.exec(code); m && out.length < max; m = re.exec(code)) {
    out.push(code.slice(Math.max(0, m.index - context), Math.min(code.length, m.index + m[0].length + context)));
  }
  return out;
}

/**
 * The places `code` calls `action`: as a quoted string (`"actPlan"`) or an
 * endpoint (`actPlan.html"`), each with the argument keys of the object that
 * follows (none when no object follows) and `context` characters either side.
 */
export function findActionCalls(code: string, action: string, context = 300): ActionCall[] {
  if (!/^[A-Za-z_][\w]{0,63}$/.test(action)) return [];
  const re = new RegExp(`(["'\`])${action}\\1|[/+"'\`]${action}\\.html(["'\`])`, 'g');
  const calls: ActionCall[] = [];
  for (let m = re.exec(code); m; m = re.exec(code)) {
    const end = m.index + m[0].length;
    // An argument object follows: skip `,` and whitespace (and the closing of a template like "…" + x).
    const after = /^\s*,\s*\{/.exec(code.slice(end, end + 200));
    let args: ActionArg[] = [];
    if (after) {
      const obj = balancedObject(code, end + after[0].length - 1);
      if (obj) args = topLevelKeys(obj);
    }
    const call: ActionCall = { args, snippet: code.slice(Math.max(0, m.index - context), Math.min(code.length, end + context)) };
    const enc = enclosingMethod(code, m.index);
    if (enc && enc.params.length > 0) {
      call.via = { method: enc.method, params: enc.params, callers: callersOf(code, enc.method, context) };
    }
    calls.push(call);
    if (calls.length >= 8) break;
  }
  // The calls that pass an argument object say the most: list them first (the sort is stable).
  return calls.sort((a, b) => Number(b.args.length > 0) - Number(a.args.length > 0)).slice(0, 5);
}

/**
 * Action calls whose action name is a variable (`bgaPerformAction(e, {row_id: r})`): the snippet shows which
 * names it takes. Only BGA's own senders are looked for: ajaxcall, bgaPerformAction, performAction.
 */
export function findDynamicCalls(code: string, context = 300, max = 10): ActionCall[] {
  const re = /\b(?:ajaxcall|bgaPerformAction|performAction)\(\s*([A-Za-z_$][\w$]*)\s*([,)])/g;
  const calls: ActionCall[] = [];
  for (let m = re.exec(code); m && calls.length < max; m = re.exec(code)) {
    const end = m.index + m[0].length;
    let args: ActionArg[] = [];
    if (m[2] === ',') {
      const after = /^\s*\{/.exec(code.slice(end, end + 50));
      if (after) {
        const obj = balancedObject(code, end + after[0].length - 1);
        if (obj) args = topLevelKeys(obj);
      }
    }
    calls.push({ args, snippet: code.slice(Math.max(0, m.index - context), Math.min(code.length, end + context)) });
  }
  return calls;
}
