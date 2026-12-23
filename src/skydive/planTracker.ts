/**
 * Planned-state tracker for the agent loop. Ported from walidboulanouar/freefall
 * src/freefall/brain/loop.py (MIT): Brain._hit, _snap, _focused, _plan,
 * plus safety/gate.py leaves_field_at and FOCUS_KEYS.
 *
 * Streamed lines are assessed against where earlier lines of the same turn
 * will leave the pointer, keyboard focus and held keys, so this tracks that
 * planned state; call plan() once per command, in command order.
 */
import { asWritten, Command, Element, elementName, elementRole, MAX_LABEL_CHARS, quote } from './commands.js';
import { keepsApp, movesFocus, TEXT_ROLES } from './loopRules.js';

export const FOCUS_KEYS: ReadonlySet<string> = new Set(['return', 'space']);
const LINE_BREAKS = new Set(['\n', '\r', '\x03', '\x0b', '\x0c', '\x1c', '\x1d', '\x1e', '\x85', ' ', ' ']);

/** Where typed text can first move focus out of the field, or -1 (any control character but a line break). */
export function leavesFieldAt(text: string): number {
  let i = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    const isCc = cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f);
    if (isCc && !LINE_BREAKS.has(ch)) return i;
    i += ch.length;
  }
  return -1;
}

export interface TrackedTable {
  elements: Map<number, Element>;
  table?: string | null;
}

export interface PlanAssess {
  targets: Element[];
  held: ReadonlySet<string>;
  app: string | null;
}

export class PlanTracker {
  table: TrackedTable | null = null;
  planApp: string | null = null;
  focus: Element | null = null;
  pointerAt: [number, number] | null = null;
  readonly plannedHeld = new Set<string>();
  readonly holdPoints = new Map<Command, [number, number] | null>();
  clientStale = false;
  /** Client-reported focus (client.state ax_focus); null when none. */
  clientFocus: () => Element | null = () => null;
  clicksKeepApp = false;

  constructor(initialHeld: Iterable<string> = []) {
    for (const k of initialHeld) this.plannedHeld.add(k);
  }

  /** The smallest element of this turn's table under a point, or null. */
  hit(x: number, y: number): Element | null {
    if (!this.table) return null;
    let best: { area: number; n: number; el: Element } | null = null;
    for (const [n, el] of this.table.elements) {
      const e = el as any;
      if (e.x <= x && x < e.x + e.w && e.y <= y && y < e.y + e.h) {
        const area = e.w * e.h;
        if (!best || area < best.area || (area === best.area && n < best.n)) best = { area, n, el };
      }
    }
    return best ? best.el : null;
  }

  /** What Space or Return would press: planned focus plus the client's report when newer than the last focus move. */
  focused(): Element[] {
    const out: Element[] = this.focus ? [this.focus] : [];
    if (!this.clientStale) {
      const f = this.clientFocus();
      if (f) out.push(f);
    }
    return out;
  }

  /** For a pixel click, the smallest element under the point (`button "Delete"`), for the safety gate; "" otherwise. */
  under(cmd: Command): string {
    if (!this.table || (cmd.verb !== 'click' && cmd.verb !== 'double') || !('x' in cmd.args)) return '';
    const el = this.hit(cmd.args.x, cmd.args.y);
    if (!el) return '';
    const name = elementName(el);
    return `${elementRole(el)}${name ? ' ' + quote(name.slice(0, 80)) : ''}`;
  }

  /** `point X Y` on a table element becomes `point #N` so the client flies to the element's exact frame. */
  snap(cmd: Command): Command {
    if (!this.table || cmd.verb !== 'point_at') return cmd;
    const { x, y } = cmd.args;
    let best: { area: number; n: number; el: any } | null = null;
    for (const [n, el] of this.table.elements) {
      const e = el as any;
      if (e.x <= x && x < e.x + e.w && e.y <= y && y < e.y + e.h) {
        const area = e.w * e.h;
        if (!best || area < best.area || (area === best.area && n < best.n)) best = { area, n, el: e };
      }
    }
    if (!best) return cmd;
    const label = cmd.args.label || elementName(best.el).slice(0, MAX_LABEL_CHARS);
    const line = `point #${best.n}` + (cmd.args.label ? ` ${quote(cmd.args.label)}` : '');
    return {
      verb: 'el_point',
      args: { el: best.n, element: best.el, table: this.table.table ?? null, label },
      raw: line,
      index: cmd.index,
      source: asWritten(cmd),
    } as Command;
  }

  /** Assess one line and advance the planned pointer, focus and held keys. */
  plan(cmd: Command): PlanAssess {
    const v = cmd.verb;
    const a = cmd.args;
    const held = new Set(this.plannedHeld);
    const app = this.planApp;
    const focusBefore = this.focus;
    const out: Array<Element | null> = [];
    const focusKey =
      (v === 'press' && (a.keys as string[]).some((k) => FOCUS_KEYS.has(k))) || (v === 'hold' && FOCUS_KEYS.has(a.key));
    if ((v === 'click' || v === 'double') && 'x' in a) {
      out.push(this.hit(a.x, a.y));
    } else if (v === 'drag') {
      out.push(this.hit(a.x2, a.y2));
    } else if (
      (v === 'hold' || v === 'release') &&
      (a.key === 'mouse' || (a.key === 'all' && this.plannedHeld.has('mouse'))) &&
      this.pointerAt !== null
    ) {
      out.push(this.hit(this.pointerAt[0], this.pointerAt[1]));
    } else if (focusKey || (v === 'type' && /[ \n\r]/.test(a.text))) {
      out.push(...this.focused());
    }
    const targets = out.filter((e): e is Element => !!e);

    if (['move', 'click', 'double', 'scroll'].includes(v) && 'x' in a) this.pointerAt = [a.x, a.y];
    else if (v === 'drag') this.pointerAt = [a.x2, a.y2];

    if (v === 'hold' && a.key === 'mouse') {
      this.holdPoints.set(cmd, this.pointerAt);
      this.plannedHeld.add('mouse');
    } else if (v === 'hold') this.plannedHeld.add(a.key);
    else if (v === 'release' && a.key === 'all') this.plannedHeld.clear();
    else if (v === 'release') this.plannedHeld.delete(a.key);

    if (movesFocus(cmd)) {
      this.clientStale = true;
      if ((v === 'el_type' || v === 'type') && leavesFieldAt(a.text) >= 0) {
        this.focus = null;
      } else if (v === 'el_focus' || v === 'el_type') {
        this.focus = a.element ?? null;
      } else if (v === 'type') {
        // typing stays in the focused element
      } else if (v === 'el_press' || v === 'click' || v === 'double' || focusKey) {
        const el = v === 'el_press' ? a.element : targets[0] ?? null;
        this.focus = el && TEXT_ROLES.has((el as any).role) ? el : null;
      } else {
        this.focus = null;
      }
    }

    let hit: Element | null;
    if (v === 'click' || v === 'double') hit = targets[0] ?? null;
    else if ((v === 'move' || v === 'scroll') && 'x' in a) hit = this.hit(a.x, a.y);
    else hit = null;
    if (!keepsApp(cmd, hit as any, focusBefore as any, held, this.clicksKeepApp)) this.planApp = null;
    return { targets, held, app };
  }
}
