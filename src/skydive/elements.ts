/**
 * Accessibility element tables from the client (`ax.elements`).
 * Ported from walidboulanouar/freefall src/freefall/elements.py (MIT).
 *
 * The client reads the target app's accessibility tree into a numbered table
 * (id, role, name, value, enabled, rect in the frame's pixels). The planner
 * gets it next to the screenshot and may act by id instead of guessing
 * pixels. Elements whose centre is outside the frame are dropped, so nothing
 * the screenshot does not show reaches a model through the table.
 */
import { elementName, elementRole, quote, type Element } from './commands.js';

export const MAX_ELEMENTS = 150;
export const MAX_WIRE_ELEMENTS = 300;
export const MAX_TEXT = 200;
export const PROMPT_VALUE_CHARS = 60;
export const TEXT_KEYS = ['title', 'label', 'placeholder', 'id', 'value', 'help', 'ancestor', 'dialog'] as const;
export const LAYERS = ['menu', 'popover', 'sheet', 'dialog'] as const;
export const ACTIONABLE = new Set([
  'AXButton', 'AXCheckBox', 'AXRadioButton', 'AXMenuItem', 'AXMenuButton', 'AXPopUpButton', 'AXLink',
  'AXDisclosureTriangle', 'AXTab', 'AXTextField', 'AXTextArea', 'AXSearchField', 'AXComboBox', 'AXCell',
  'AXRow', 'AXSlider', 'AXIncrementor', 'AXColorWell',
]);

const NON_PRINTABLE = /^[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}]$/u;
const isPrintableChar = (ch: string): boolean => (ch === ' ' ? true : !NON_PRINTABLE.test(ch) && !/^\p{Zs}$/u.test(ch));
const isCf = (ch: string): boolean => /^\p{Cf}$/u.test(ch);

function* printableChars(text: string): Generator<string> {
  for (const ch of text) {
    if (isPrintableChar(ch)) yield ch;
    else if (!isCf(ch)) yield ' ';
  }
}

/** One line of printable text, capped; null when empty or not a string. Format characters are dropped, not spaced. */
export function cleanText(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = [...printableChars(v)].join('');
  const out = s.split(/\s+/).filter(Boolean).join(' ').slice(0, MAX_TEXT);
  return out || null;
}

const toInt = (v: unknown): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= -(2 ** 31) && v < 2 ** 31 ? v : null;

export interface AxElement extends Element {
  role: string; x: number; y: number; w: number; h: number;
  enabled?: false; layer?: (typeof LAYERS)[number];
}

export class AxElementTable {
  constructor(
    public table: string,
    public frameSeq: number,
    public width: number,
    public height: number,
    public elements: Map<number, AxElement>,
    public truncated = false,
    public t: number = Date.now(),
  ) {}
  get(n: number): AxElement | undefined { return this.elements.get(n); }
  get size(): number { return this.elements.size; }
  fits(width: number, height: number): boolean { return this.width === width && this.height === height; }

  /** Compact prompt lines: `#2 button "Search" @734,144`. */
  lines(space: 'pixels' | 'norm1000' = 'pixels', limit = MAX_ELEMENTS): string[] {
    const out: string[] = [];
    for (const [n, el] of [...this.elements].slice(0, limit)) {
      let cx = el.x + Math.trunc(el.w / 2);
      let cy = el.y + Math.trunc(el.h / 2);
      if (space === 'norm1000') {
        cx = Math.round((cx * 1000) / Math.max(1, this.width));
        cy = Math.round((cy * 1000) / Math.max(1, this.height));
      }
      const name = elementName(el);
      let line = `#${n} ${elementRole(el)}`;
      if (name) line += ' ' + quote(name.slice(0, PROMPT_VALUE_CHARS));
      const value = el.value;
      if (typeof value === 'string' && value && value !== name) line += ' = ' + quote(value.slice(0, PROMPT_VALUE_CHARS));
      if (el.enabled === false) line += ' (disabled)';
      if (el.layer) line += ` (in open ${el.layer})`;
      out.push(`${line} @${cx},${cy}`);
    }
    return out;
  }

  /** Names and values for a decision question ("App state ..."). */
  stateText(limit = 40): string {
    const parts: string[] = [];
    for (const el of [...this.elements.values()].slice(0, limit)) {
      const name = elementName(el);
      const value = el.value;
      if (!(name || value)) continue;
      let s = name ? `${elementRole(el)} ${quote(name.slice(0, 40))}` : elementRole(el);
      if (typeof value === 'string' && value && value !== name) s += ` = ${quote(value.slice(0, PROMPT_VALUE_CHARS))}`;
      parts.push(s);
    }
    return parts.join('; ');
  }
}

/** Validate an `ax.elements` payload. Throws on malformed input. */
export function parseTable(data: Record<string, unknown>): AxElementTable {
  const { table, frame_seq: seq, frame, elements: els } = data as Record<string, unknown>;
  if (!(typeof table === 'string' && table.length > 0 && table.length <= 64 && [...table].every(isPrintableChar)))
    throw new Error('invalid element table id');
  const seqN = toInt(seq);
  if (seqN === null || seqN < 0) throw new Error('invalid element table frame_seq');
  if (!(Array.isArray(frame) && frame.length === 2 && frame.every((v) => { const i = toInt(v); return i !== null && i > 0; })))
    throw new Error('invalid element table frame size');
  if (!Array.isArray(els) || els.length > MAX_WIRE_ELEMENTS) throw new Error('invalid or oversized element list');
  const [w, h] = frame as [number, number];
  const out = new Map<number, AxElement>();
  const seen = new Set<number>();
  for (const e of els) {
    if (typeof e !== 'object' || e === null || Array.isArray(e)) throw new Error('invalid element');
    const rec = e as Record<string, unknown>;
    const n = toInt(rec.n);
    const role = cleanText(rec.role);
    const box = ['x', 'y', 'w', 'h'].map((k) => toInt(rec[k]));
    if (n === null || n < 1 || role === null || box.includes(null) || seen.has(n)) throw new Error('invalid element');
    seen.add(n);
    const [x, y, ew, eh] = box as number[];
    const cx = x + Math.trunc(ew / 2);
    const cy = y + Math.trunc(eh / 2);
    if (ew <= 0 || eh <= 0 || !(cx >= 0 && cx < w && cy >= 0 && cy < h)) continue;
    const el: AxElement = { role: role.slice(0, 64), x, y, w: ew, h: eh };
    for (const k of TEXT_KEYS) {
      const v = cleanText(rec[k]);
      if (v) el[k] = v;
    }
    if (rec.enabled === false) el.enabled = false;
    if (typeof rec.layer === 'string' && (LAYERS as readonly string[]).includes(rec.layer)) el.layer = rec.layer as AxElement['layer'];
    out.set(n, el);
    if (out.size >= MAX_ELEMENTS) break;
  }
  const capped = out.size >= MAX_ELEMENTS && els.length > out.size;
  return new AxElementTable(table, seqN, w, h, out, data.truncated === true || capped);
}

/** The newest table from the client, with bounded waiting for one that matches a frame. */
export class ElementStore {
  latest: AxElementTable | null = null;
  received = 0;
  private waiters = new Set<() => void>();
  private replacedWaiters = new Set<() => void>();

  private wake(replaced: boolean): void {
    for (const w of [...this.waiters]) w();
    if (replaced) for (const w of [...this.replacedWaiters]) w();
  }

  put(table: AxElementTable): void {
    this.latest = table;
    this.received++;
    this.wake(true);
  }

  /** A full table, or `unchanged: true` saying the named table still holds for a newer frame. */
  receive(data: Record<string, unknown>): void {
    if (data.unchanged === true) {
      const t = this.latest;
      const seq = toInt(data.frame_seq);
      const frame = data.frame;
      if (t && data.table === t.table && seq !== null && Array.isArray(frame) && frame[0] === t.width && frame[1] === t.height && frame.length === 2) {
        t.frameSeq = Math.max(t.frameSeq, seq);
        this.received++;
        this.wake(false);
      }
      return;
    }
    this.put(parseTable(data));
  }

  clear(): void { this.latest = null; }

  forFrame(width: number, height: number): AxElementTable | null {
    const t = this.latest;
    return t && t.fits(width, height) ? t : null;
  }

  /** Wait for new contents; an `unchanged` update only advances frameSeq. */
  async nextTable(previous: AxElementTable | null): Promise<AxElementTable> {
    while (this.latest === null || this.latest === previous) {
      await new Promise<void>((resolve) => {
        const done = (): void => { this.replacedWaiters.delete(done); resolve(); };
        this.replacedWaiters.add(done);
      });
    }
    return this.latest;
  }

  /** The newest table for this frame size, waiting (bounded) for one read at or after frame `seq`. */
  async waitFor(seq: number, width: number, height: number, timeoutMs = 300): Promise<AxElementTable | null> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const t = this.latest;
      if (t && t.frameSeq >= seq) break;
      const left = end - Date.now();
      if (left <= 0 || this.received === 0) break;
      await new Promise<void>((resolve) => {
        const finish = (): void => { clearTimeout(timer); this.waiters.delete(finish); resolve(); };
        const timer = setTimeout(finish, left);
        this.waiters.add(finish);
      });
    }
    return this.forFrame(width, height);
  }
}
