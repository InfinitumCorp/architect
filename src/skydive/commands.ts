/**
 * Line-command grammar, incremental parser and validation.
 * Ported from walidboulanouar/freefall src/freefall/commands.py (MIT).
 *
 * One command per line; a line is executed as soon as its newline arrives.
 *
 *   move X Y   click X Y [left|right|middle] [xN]   double X Y   drag X1 Y1 X2 Y2
 *   scroll X Y DX DY   type "text"   press KEY[+KEY]   hold KEY | release KEY
 *   hold mouse [button] | release mouse   wait MS   inspect X Y W H   copy X Y W H
 *   say "..."   done "..."   note "..."   task add "..." | task activate ID | task done ID
 *   open "App|folder|https link"   point "instruction"   point X Y ["label"]
 *   press #N | click #N | type #N "text" | focus #N | point #N ["label"]
 *
 * The overlay drawing verbs (box, circle, arrow, ink, ...) belong to the UI layer
 * and are deliberately not ported. The parser is lenient with what models write:
 * bullets, numbering, backticks, code fences, commas between numbers,
 * `click(10, 20)` and smart quotes are accepted. Prose lines that do not start
 * with a verb are ignored (kept in `LineParser.prose`).
 */
import { MODIFIERS, normalizeKey, parseCombo } from './keys.js';
import { linkError } from './openLinks.js';

export const VERBS = new Set([
  'move', 'click', 'double', 'drag', 'scroll', 'type', 'press', 'hold', 'release', 'wait', 'inspect',
  'say', 'done', 'task', 'note', 'point', 'focus', 'open', 'copy',
]);
export const VERB_ALIASES: Readonly<Record<string, string>> = {
  doubleclick: 'double', double_click: 'double', dblclick: 'double', rightclick: 'click', right_click: 'click',
  mouse_move: 'move', hover: 'move', key: 'press', hotkey: 'press', keypress: 'press', sleep: 'wait',
  finish: 'done', write: 'type',
};
export const ELEMENT_VERBS = new Set(['el_press', 'el_type', 'el_focus']);
export const MUTATING = new Set(['click', 'double', 'drag', 'type', 'press', 'hold', 'scroll', 'open', 'copy', ...ELEMENT_VERBS]);
export const POINTER = new Set(['move', 'click', 'double', 'drag', 'scroll', 'inspect']);
export const MAX_STROKES_PER_TURN = 6;
export const MAX_STROKE_POINTS = 40;
export const RECT_VERBS = new Set(['inspect', 'highlight', 'copy']);
export const SHOW_VERBS = new Set(['point_at', 'el_point']);
export const ELEMENT_REF_VERBS = new Set([...ELEMENT_VERBS, 'el_point']);
export const COORD_VERBS = new Set([...POINTER, 'point_at', 'copy']);
/** Everything Guide mode lets through. Anything else is refused. */
export const GUIDE_VERBS = new Set(['say', 'done', 'note', 'task', 'wait', 'inspect', ...SHOW_VERBS]);
const STRING_VERBS = new Set(['type', 'say', 'done', 'note', 'point', 'open']);
export const MAX_WAIT_MS = 10_000;
export const MIN_COPY_PX = 8;
export const MAX_TYPE_CHARS = 2_000;
export const MAX_POINT_CHARS = 200;
export const MAX_OPEN_CHARS = 200;
export const MAX_LABEL_CHARS = 120;
export const MAX_ELEMENT_ID = 100_000;

export type Element = Record<string, unknown>;
export interface ElementTable {
  get(n: number): Element | undefined;
  table?: string | null;
}

export interface Command {
  verb: string;
  args: Record<string, any>;
  raw: string;
  index: number;
  /** The line as the model wrote it, when `raw` was rewritten. */
  source?: string | null;
}
export interface Rejected {
  raw: string;
  reason: string;
  index: number;
}
export type Parsed = Command | Rejected;
export const isCommand = (p: Parsed): p is Command => 'verb' in p;
export const asWritten = (c: Command): string => c.source || c.raw;

export function quote(text: string): string {
  const s = text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\t/g, '\\t').replace(/\r/g, '\\r');
  return `"${s}"`;
}

const NAME_KEYS = ['title', 'label', 'placeholder', 'help', 'id'];
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

export function elementName(el: Element): string {
  for (const k of NAME_KEYS) {
    const v = str(el[k]);
    if (v) return v;
  }
  return '';
}
export function elementRole(el: Element): string {
  const r = String(el.role ?? '');
  return (r.startsWith('AX') ? r.slice(2) : r).toLowerCase() || 'element';
}
export function elementDescribe(el: Element): string {
  const name = elementName(el);
  if (name) return `${elementRole(el)} ${quote(name.slice(0, 80))}`;
  const anc = str(el.ancestor);
  if (anc) return `${elementRole(el)} in ${quote(anc.slice(0, 80))}`;
  return elementRole(el);
}
export function elementNames(el: Element): string[] {
  const out = NAME_KEYS.map((k) => str(el[k])).filter((v): v is string => !!v);
  if (!out.length) {
    const a = str(el.ancestor);
    if (a) out.push(a);
  }
  return out;
}
export function elementDialog(el: Element): string {
  return typeof el.dialog === 'string' ? el.dialog.trim() : '';
}
export function commandElement(cmd: Command): Element | null {
  return ELEMENT_REF_VERBS.has(cmd.verb) ? (cmd.args.element ?? null) : null;
}
export function elementText(cmd: Command): string {
  const el = commandElement(cmd);
  return el ? elementDescribe(el) : '';
}
export function describeCommand(cmd: Command): string {
  const what = elementText(cmd);
  return what ? `${cmd.raw} (${what})` : cmd.raw;
}

const PREFIX = /^\s*(?:[-*•>]+\s*|\d+[.)]\s+|`+)?/;
const NUM = '-?\\d+(?:\\.\\d+)?';
const NUM_RE = new RegExp('^' + NUM);
const NUM_FULL = new RegExp('^' + NUM + '$');
const SMART: Record<string, string> = { '“': '"', '”': '"', '„': '"', '‘': "'", '’': "'" };

const isQuoteChar = (c: string | undefined) => c === '"' || c === "'";
const printable = (s: string) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cn}]/u.test(s);

/** Python's round(): half to even. */
function pyRound(v: number): number {
  const f = Math.floor(v);
  const d = v - f;
  if (d < 0.5) return f;
  if (d > 0.5) return f + 1;
  return f % 2 === 0 ? f : f + 1;
}

export function unquote(text: string): string {
  const s = text.trim();
  if (s.length >= 2 && s[0] === s[s.length - 1] && isQuoteChar(s[0])) {
    const body = s.slice(1, -1);
    const out: string[] = [];
    for (let i = 0; i < body.length; ) {
      const ch = body[i];
      if (ch === '\\' && i + 1 < body.length) {
        const nxt = body[i + 1];
        const map: Record<string, string> = { n: '\n', r: '\r', t: '\t', '"': '"', "'": "'", '\\': '\\' };
        out.push(map[nxt] ?? '\\' + nxt);
        i += 2;
        continue;
      }
      out.push(ch);
      i++;
    }
    return out.join('');
  }
  return s;
}

function unterminatedQuote(text: string): boolean {
  const s = text.trim();
  if (!s || !isQuoteChar(s[0])) return false;
  let i = 1;
  while (i < s.length) {
    if (s[i] === '\\') {
      i += 2;
      continue;
    }
    if (s[i] === s[0]) return false;
    i++;
  }
  return true;
}

function clean(line: string): string {
  let s = [...line].map((c) => SMART[c] ?? c).join('').trim();
  s = s.replace(PREFIX, '');
  s = s.replace(/`+$/, '').trim();
  s = s.replace(/^([A-Za-z_]+)\((.*)\)\s*;?$/s, '$1 $2');
  return s;
}

function nums(tokens: string[], n: number): number[] | null {
  if (tokens.length < n) return null;
  const out: number[] = [];
  for (const t of tokens.slice(0, n)) {
    if (!NUM_FULL.test(t)) return null;
    const v = parseFloat(t);
    if (!(v >= -(2 ** 31) && v <= 2 ** 31 - 1)) return null;
    out.push(pyRound(v));
  }
  return out;
}

function labelOf(tailIn: string): string | null {
  let tail = tailIn.trim();
  if (tail.startsWith(':')) tail = tail.slice(1).trim();
  if (!tail) return '';
  if (!(tail.length >= 2 && isQuoteChar(tail[0]) && tail[tail.length - 1] === tail[0])) return null;
  const text = unquote(tail).split(/\s+/).filter(Boolean).join(' ');
  if (text.length > MAX_LABEL_CHARS || !printable(text)) return null;
  return text;
}

const ELEMENT_RE = /^#(\d{1,6})\b(.*)$/s;

function elementLine(
  verb: string, verbRaw: string, verbWord: string, rest: string, raw: string, index: number,
  elements: ElementTable | null | undefined,
): Parsed | null {
  const bad = (reason: string): Rejected => ({ raw, reason, index });
  const m = ELEMENT_RE.exec(rest);
  if (!m) return verbWord[0] !== verbWord[0].toLowerCase() ? null : bad(`${verb} needs #N (an element id from the table)`);
  const n = parseInt(m[1], 10);
  let tail = m[2].trim();
  if (!(n >= 1 && n <= MAX_ELEMENT_ID)) return bad(`no element #${n} in the table`);
  let text: string | null = null;
  let label: string | null = null;
  let kind: string;
  if (verb === 'point') {
    label = labelOf(tail);
    if (label === null) return bad('point #N takes an optional quoted label: point #N "label"');
    kind = 'el_point';
  } else if (verb === 'press' || verb === 'click') {
    if (verbRaw === 'rightclick' || verbRaw === 'right_click' || tail) {
      return bad('press #N takes no options; use coordinates for right or multiple clicks');
    }
    kind = 'el_press';
  } else if (verb === 'focus') {
    if (tail) return bad('focus #N takes no options');
    kind = 'el_focus';
  } else {
    if (tail.startsWith(':')) tail = tail.slice(1).trim();
    if (!(tail.length >= 2 && isQuoteChar(tail[0]) && tail[tail.length - 1] === tail[0])) {
      return bad('type #N needs quoted text: type #N "text"');
    }
    text = unquote(tail);
    if (!text) return bad('type needs text');
    if (text.length > MAX_TYPE_CHARS) return bad(`type text longer than ${MAX_TYPE_CHARS} chars`);
    kind = 'el_type';
  }
  if (!elements) return bad('no element table this turn; use coordinates');
  const el = elements.get(n);
  if (!el || typeof el !== 'object') return bad(`no element #${n} in the table`);
  if (kind !== 'el_focus' && kind !== 'el_point' && el.enabled === false) return bad(`element #${n} is disabled`);
  const args: Record<string, any> = { el: n, element: el, table: elements.table ?? null };
  let line: string;
  if (kind === 'el_point') {
    args.label = label || elementName(el).slice(0, MAX_LABEL_CHARS);
    line = `point #${n}` + (label ? ` ${quote(label)}` : '');
  } else if (text === null) {
    line = `${kind === 'el_focus' ? 'focus' : 'press'} #${n}`;
  } else {
    args.text = text;
    line = `type #${n} ${quote(text)}`;
  }
  return { verb: kind, args, raw: line, index, source: raw !== line ? raw : null };
}

export interface ParseOpts {
  width?: number | null;
  height?: number | null;
  index?: number;
  elements?: ElementTable | null;
}

/** Parse one line. Returns null for blank lines and prose. */
export function parseLine(line: string, opts: ParseOpts = {}): Parsed | null {
  const { width = null, height = null, index = 0, elements = null } = opts;
  const s = clean(line);
  if (!s || s.startsWith('#') || s.startsWith('//')) return null;
  const m = /^([A-Za-z_]+)\b(.*)$/s.exec(s);
  if (!m) return null;
  const verbRaw = m[1].toLowerCase();
  let rest = m[2].trim();
  const verb = VERB_ALIASES[verbRaw] ?? verbRaw;
  if (!VERBS.has(verb)) return null;
  const raw = s;
  const bad = (reason: string): Rejected => ({ raw, reason, index });
  const inBounds = (x: number, y: number) =>
    width === null || height === null ? x >= 0 && y >= 0 : x >= 0 && x < width && y >= 0 && y < height;
  const verbWord = m[1];

  if (verb === 'focus' || ((verb === 'press' || verb === 'click' || verb === 'type' || verb === 'point') && rest.startsWith('#'))) {
    return elementLine(verb, verbRaw, verbWord, rest, raw, index, elements);
  }

  if (verb === 'point' && NUM_RE.test(rest)) {
    const pm = new RegExp(`^(${NUM})[\\s,]+(${NUM})(.*)$`, 's').exec(rest);
    const xy = pm ? nums([pm[1], pm[2]], 2) : null;
    if (!xy) return bad('point needs X Y: point X Y "label"');
    if (!inBounds(xy[0], xy[1])) return bad(`point ${xy[0]},${xy[1]} outside screenshot`);
    const label = labelOf(pm![3]);
    if (label === null) return bad('point X Y takes an optional quoted label: point X Y "label"');
    return { verb: 'point_at', args: { x: xy[0], y: xy[1], label }, raw, index };
  }

  if (STRING_VERBS.has(verb)) {
    const quoted = rest.length >= 2 && isQuoteChar(rest[0]) && rest[rest.length - 1] === rest[0];
    if (!quoted && verbWord[0] !== verbWord[0].toLowerCase()) return null;
    if (rest.startsWith(':')) rest = rest.slice(1).trim();
    if (unterminatedQuote(rest)) return bad('unterminated quoted string');
    const text = unquote(rest);
    if (verb === 'type' && !text) return bad('type needs text');
    if (verb === 'type' && text.length > MAX_TYPE_CHARS) return bad(`type text longer than ${MAX_TYPE_CHARS} chars`);
    if (verb === 'point' && !(text.trim() && text.length <= MAX_POINT_CHARS && printable(text))) {
      return bad(`point needs one short instruction (1-${MAX_POINT_CHARS} printable chars)`);
    }
    if (verb === 'open') {
      if (!(text.trim() && text.length <= MAX_OPEN_CHARS && printable(text))) {
        return bad(`open needs an app, folder or link (1-${MAX_OPEN_CHARS} printable chars)`);
      }
      const err = linkError(text);
      if (err) return bad(err);
    }
    return { verb, args: { text }, raw, index };
  }

  const tokens = rest.split(/[\s,]+/).filter(Boolean);

  if (verb === 'move' || verb === 'double') {
    const xy = nums(tokens, 2);
    if (!xy) return tokens.length && NUM_RE.test(tokens[0]) ? bad(`${verb} needs X Y`) : null;
    if (!inBounds(xy[0], xy[1])) return bad(`point ${xy[0]},${xy[1]} outside screenshot`);
    return { verb, args: { x: xy[0], y: xy[1] }, raw, index };
  }

  if (verb === 'click') {
    const xy = nums(tokens, 2);
    if (!xy) return tokens.length && NUM_RE.test(tokens[0]) ? bad('click needs X Y') : null;
    if (!inBounds(xy[0], xy[1])) return bad(`point ${xy[0]},${xy[1]} outside screenshot`);
    let button = verbRaw === 'rightclick' || verbRaw === 'right_click' ? 'right' : 'left';
    let count = 1;
    for (const t of tokens.slice(2)) {
      const tl = t.toLowerCase();
      if (tl === 'left' || tl === 'right' || tl === 'middle') button = tl;
      else if (/^x[1-3]$/.test(tl)) count = parseInt(tl.slice(1), 10);
      else return bad(`unknown click option '${t}'`);
    }
    return { verb: 'click', args: { x: xy[0], y: xy[1], button, count }, raw, index };
  }

  if (verb === 'drag') {
    const v = nums(tokens, 4);
    if (!v) return bad('drag needs X1 Y1 X2 Y2');
    if (!(inBounds(v[0], v[1]) && inBounds(v[2], v[3]))) return bad('drag point outside screenshot');
    return { verb, args: { x1: v[0], y1: v[1], x2: v[2], y2: v[3] }, raw, index };
  }

  if (verb === 'scroll') {
    const v = nums(tokens, 4);
    if (!v) return bad('scroll needs X Y DX DY');
    if (!inBounds(v[0], v[1])) return bad('scroll point outside screenshot');
    return { verb, args: { x: v[0], y: v[1], dx: v[2], dy: v[3] }, raw, index };
  }

  if (verb === 'inspect') {
    const v = nums(tokens, 4);
    if (!v) return bad('inspect needs X Y W H');
    if (v[2] <= 0 || v[3] <= 0) return bad('inspect needs positive W H');
    return { verb, args: { x: v[0], y: v[1], w: v[2], h: v[3] }, raw, index };
  }

  if (verb === 'copy') {
    const v = nums(tokens, 4);
    if (!v) return bad('copy needs X Y W H');
    if (v[2] < MIN_COPY_PX || v[3] < MIN_COPY_PX) return bad(`copy needs W and H of at least ${MIN_COPY_PX}`);
    if (!inBounds(v[0], v[1])) return bad('copy region starts outside screenshot');
    return { verb, args: { x: v[0], y: v[1], w: v[2], h: v[3] }, raw, index };
  }

  if (verb === 'press') {
    if (!tokens.length) return bad('press needs KEY[+KEY]');
    const combo = rest.includes('+') ? parseCombo(rest.replace(/ /g, '')) : parseCombo(tokens[0]);
    if (!combo) return bad(`unknown key in '${rest}'`);
    return { verb, args: { keys: combo }, raw, index };
  }

  if (verb === 'hold' || verb === 'release') {
    if (!tokens.length) return bad(`${verb} needs KEY`);
    if (tokens[0].toLowerCase() === 'mouse') {
      const button = tokens.length > 1 ? tokens[1].toLowerCase() : 'left';
      if (!['left', 'right', 'middle'].includes(button)) return bad(`unknown mouse button '${tokens[1]}'`);
      return { verb, args: { key: 'mouse', button, modifier: false }, raw, index };
    }
    const key = normalizeKey(tokens[0]);
    if (key === null) {
      if (verb === 'release' && tokens[0].toLowerCase() === 'all') return { verb: 'release', args: { key: 'all' }, raw, index };
      return bad(`unknown key '${tokens[0]}'`);
    }
    return { verb, args: { key, modifier: MODIFIERS.has(key) }, raw, index };
  }

  if (verb === 'wait') {
    const v = nums(tokens, 1);
    if (!v) return bad('wait needs MS');
    if (!(v[0] >= 0 && v[0] <= MAX_WAIT_MS)) return bad(`wait must be 0-${MAX_WAIT_MS} ms`);
    return { verb, args: { ms: v[0] }, raw, index };
  }

  if (verb === 'task') {
    const sp = rest.search(/\s/);
    const sub = (sp < 0 ? rest : rest.slice(0, sp)).toLowerCase();
    const tail = sp < 0 ? '' : rest.slice(sp + 1);
    if (sub === 'add') {
      if (unterminatedQuote(tail)) return bad('unterminated quoted string');
      const text = unquote(tail);
      if (!text) return bad('task add needs text');
      return { verb, args: { op: 'add', text }, raw, index };
    }
    if (sub === 'activate' || sub === 'done') {
      const tid = tail.trim().replace(/^"+|"+$/g, '');
      if (!/^[0-9]{1,18}$/.test(tid)) return bad(`task ${sub} needs a numeric ID`);
      return { verb, args: { op: sub, id: Number(tid) }, raw, index };
    }
    return bad('task needs add|activate|done');
  }
  return null;
}

// ----------------------------------------------------------------- coordinates
export const PIXELS = 'pixels';
export const NORM1000 = 'norm1000';
export const COORDINATE_SPACES = [PIXELS, NORM1000] as const;
export type CoordinateSpace = (typeof COORDINATE_SPACES)[number];
export const GRID = 1000;

export function gridToPx(value: number, size: number): number {
  const v = Number.isNaN(value) ? 0 : Math.max(0, Math.min(GRID - 1, value));
  return Math.max(0, Math.min(size - 1, Math.trunc((v / GRID) * size)));
}
export function gridLenToPx(value: number, size: number): number {
  const v = Number.isNaN(value) ? 0 : Math.max(0, Math.min(GRID, value));
  return Math.max(1, pyRound((v / GRID) * size));
}

/** Canonical line for a pointer command (used after a coordinate change). */
export function formatCommand(cmd: Command): string {
  const a = cmd.args;
  if (cmd.verb === 'move' || cmd.verb === 'double') return `${cmd.verb} ${a.x} ${a.y}`;
  if (cmd.verb === 'click') return `click ${a.x} ${a.y} ${a.button}` + (a.count > 1 ? ` x${a.count}` : '');
  if (cmd.verb === 'drag') return `drag ${a.x1} ${a.y1} ${a.x2} ${a.y2}`;
  if (cmd.verb === 'scroll') return `scroll ${a.x} ${a.y} ${a.dx} ${a.dy}`;
  if (RECT_VERBS.has(cmd.verb)) return `${cmd.verb} ${a.x} ${a.y} ${a.w} ${a.h}`;
  if (cmd.verb === 'point_at') return `point ${a.x} ${a.y}` + (a.label ? ` ${quote(a.label)}` : '');
  return cmd.raw;
}

/** Convert a command written on the 0-1000 grid to frame pixels (scroll amounts stay). */
export function gridToFrame(cmd: Command, width: number, height: number): Command {
  if (!COORD_VERBS.has(cmd.verb)) return cmd;
  const a = { ...cmd.args };
  for (const [kx, ky] of [['x', 'y'], ['x1', 'y1'], ['x2', 'y2']] as const) {
    if (kx in a) {
      a[kx] = gridToPx(a[kx], width);
      a[ky] = gridToPx(a[ky], height);
    }
  }
  if (RECT_VERBS.has(cmd.verb)) {
    a.w = gridLenToPx(a.w, width);
    a.h = gridLenToPx(a.h, height);
  }
  const out: Command = { verb: cmd.verb, args: a, raw: cmd.raw, index: cmd.index, source: cmd.raw };
  out.raw = formatCommand(out);
  return out;
}

/** Feed streamed text; get complete, validated commands back immediately. */
export class LineParser {
  buffer = '';
  count = 0;
  inFence = false;
  prose: string[] = [];
  constructor(
    public width: number | null = null,
    public height: number | null = null,
    public space: CoordinateSpace = PIXELS,
    public elements: ElementTable | null = null,
  ) {
    if (!COORDINATE_SPACES.includes(space)) {
      throw new Error(`unknown coordinate space '${space}'; use one of ${COORDINATE_SPACES.join(', ')}`);
    }
    if (space === NORM1000 && !(width && height && width > 0 && height > 0)) {
      throw new Error(`${NORM1000} needs the frame width and height, got ${width}x${height}`);
    }
  }

  feed(chunk: string): Parsed[] {
    this.buffer += chunk;
    const out: Parsed[] = [];
    let nl: number;
    while ((nl = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, nl);
      this.buffer = this.buffer.slice(nl + 1);
      out.push(...this.line(line));
    }
    return out;
  }

  flush(): Parsed[] {
    const line = this.buffer;
    this.buffer = '';
    return line.trim() ? this.line(line) : [];
  }

  private line(lineIn: string): Parsed[] {
    let line = lineIn;
    const stripped = line.trim();
    if (stripped.startsWith('```')) {
      this.inFence = !this.inFence;
      const rest = stripped.replace(/^`+/, '').trim();
      if (!rest || (/^[A-Za-z0-9_-]+$/.test(rest) && !VERBS.has(rest.toLowerCase()))) return [];
      line = rest;
    }
    let p: Parsed | null;
    if (this.space === NORM1000) {
      p = parseLine(line, { width: GRID + 1, height: GRID + 1, index: this.count, elements: this.elements });
      if (p && isCommand(p)) p = gridToFrame(p, this.width!, this.height!);
    } else {
      p = parseLine(line, { width: this.width, height: this.height, index: this.count, elements: this.elements });
    }
    if (p === null) {
      if (stripped) this.prose.push(stripped);
      return [];
    }
    this.count++;
    return [p];
  }
}

export function parseAll(
  text: string,
  opts: { width?: number | null; height?: number | null; space?: CoordinateSpace; elements?: ElementTable | null } = {},
): Parsed[] {
  const p = new LineParser(opts.width ?? null, opts.height ?? null, opts.space ?? PIXELS, opts.elements ?? null);
  return [...p.feed(text), ...p.flush()];
}

/** Convention by model id, for adapters that serve many vendors' models. */
export function modelSpace(modelIn: string): CoordinateSpace {
  const model = modelIn.toLowerCase();
  const name = model.slice(model.lastIndexOf('/') + 1);
  if (/^(?:qwen3-vl|qwen3\.5|holo-?3(?:\.\d+)?)(?:$|[:-])/.test(name)) return NORM1000;
  return model.includes('gemini') ? NORM1000 : PIXELS;
}
