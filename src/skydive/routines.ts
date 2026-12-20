/**
 * Portable routine steps from an acknowledged task, the session-only routine
 * catalog and gated replay. Ported from walidboulanouar/freefall
 * src/freefall/tasks/routines.py and server/routines.py (MIT).
 * Never serialises a raw command or AX value.
 */
import { Command, commandElement, Element, elementDialog, elementName, MUTATING, parseLine, quote, isCommand } from './commands.js';
import { ACTIONABLE, AxElementTable } from './elements.js';
import { fastField, fastNameOk, SENSITIVE_FIELD } from './fieldGuard.js';
import { redact } from './redact.js';
import { readings } from './risk.js';

export const MAX_STEPS = 40;
export const MAX_ROUTINES = 32;

/** A routine this build cannot replay, naming the entry and the reason. */
export class RoutineError extends Error {
  constructor(message: string) { super(message); this.name = 'RoutineError'; }
}

const isPrintable = (s: string): boolean => [...s].every((c) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(c) && (c === ' ' || !/\p{Zs}/u.test(c)));

function publicLine(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length > 0 && [...value].length <= limit && value.trim() !== '' && isPrintable(value) && redact(value) === value;
}

function searchField(el: Element): boolean {
  return fastField(el) && (el.role === 'AXSearchField' || elementName(el).toLowerCase().includes('search'));
}

function word(request: string, index: unknown): string {
  const words = request.split(/\s+/).filter(Boolean);
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 1 || index > words.length) throw new Error('invalid routine word');
  const w = words[index - 1];
  if ([...w].length > 40 || !/^\p{L}+$/u.test(w) || !fastNameOk(w)) throw new Error('not a plain search term');
  return w;
}

function validGoal(request: string, target: string): boolean {
  return publicLine(request, 512) && publicLine(target, 256) && !readings(request).some((r) => SENSITIVE_FIELD.test(r));
}

export interface StepPayload { action: string; role?: string; label?: string; word?: number }

export class Step {
  constructor(public readonly action: string, public readonly role = '', public readonly label = '', public readonly word: number | null = null) {}

  payload(): StepPayload {
    if (this.action === 'plan' && !this.role) return { action: 'plan' };
    const out: StepPayload = { action: this.action, role: this.role, label: this.label };
    if (this.word !== null) out.word = this.word;
    return out;
  }

  static read(data: unknown, request: string, where = 'routine step'): Step {
    if (data && typeof data === 'object' && !Array.isArray(data) && Object.keys(data).length === 1 && (data as any).action === 'plan') return new Step('plan');
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new RoutineError(`${where}: expected an object, not ${data === null ? 'null' : Array.isArray(data) ? 'array' : typeof data}`);
    const d = data as Record<string, unknown>;
    const { action, role, label } = d;
    if (typeof action !== 'string' || !['press', 'focus', 'type', 'plan'].includes(action))
      throw new RoutineError(`${where}: unknown action ${JSON.stringify(action)}; a step is press, focus, type or plan`);
    if (typeof role !== 'string' || !ACTIONABLE.has(role)) throw new RoutineError(`${where}: role ${JSON.stringify(role)} is not one a routine can replay`);
    if (!publicLine(label, 200)) throw new RoutineError(`${where}: the label must be 1-200 printable characters with nothing secret in it`);
    const step = new Step(action, role, label, (d.word as number | undefined) ?? null);
    if (action === 'type') {
      if (!searchField({ role, title: label })) throw new RoutineError(`${where}: ${JSON.stringify(label)} is not a search field, so a typed word cannot be replayed`);
      try { word(request, step.word); } catch (e) { throw new RoutineError(`${where}: ${(e as Error).message}`); }
    } else if ('word' in d) {
      throw new RoutineError(`${where}: only a type step carries a word`);
    }
    const expected = step.payload() as unknown as Record<string, unknown>;
    const same = Object.keys(d).length === Object.keys(expected).length && Object.keys(expected).every((k) => d[k] === expected[k]);
    if (!same) {
      const extra = Object.keys(d).filter((k) => !(k in expected)).sort();
      throw new RoutineError(`${where}: ${extra.length ? `unexpected field ${extra.map((k) => `'${k}'`).join(', ')}` : 'the step does not say what it does'}`);
    }
    return step;
  }

  /** Rebuild an element command for exactly one enabled target in this frame. */
  resolve(table: AxElementTable, request: string): Command | null {
    if (this.action === 'plan' || table.truncated) return null;
    const matches = [...table.elements].filter(([, el]) => el.role === this.role && elementName(el) === this.label);
    if (matches.length !== 1) return null;
    const [n, el] = matches[0];
    if (el.enabled === false || elementDialog(el)) return null;
    let line = `${this.action} #${n}`;
    if (this.action === 'type') {
      if (!searchField(el)) return null;
      line += ' ' + quote(word(request, this.word));
    }
    const cmd = parseLine(line, { width: table.width, height: table.height, elements: table });
    return cmd && isCommand(cmd) ? cmd : null;
  }
}

export class Routine {
  constructor(public readonly request: string, public readonly target: string, public readonly steps: readonly Step[]) {}

  payload(): { request: string; target: string; steps: StepPayload[] } {
    return { request: this.request, target: this.target, steps: this.steps.map((s) => s.payload()) };
  }

  static read(data: unknown, where = 'routine'): Routine {
    const keys = data && typeof data === 'object' && !Array.isArray(data) ? Object.keys(data).sort().join(',') : '';
    if (keys !== 'request,steps,target') throw new RoutineError(`${where}: a plan holds exactly request, target and steps`);
    const { request, target, steps } = data as Record<string, unknown>;
    if (!publicLine(request, 512)) throw new RoutineError(`${where}: the request must be 1-512 printable characters with nothing secret in it`);
    if (readings(request).some((r) => SENSITIVE_FIELD.test(r))) throw new RoutineError(`${where}: the request reads like it holds a secret, so it is never saved`);
    if (!publicLine(target, 256)) throw new RoutineError(`${where}: the target must be 1-256 printable characters with nothing secret in it`);
    if (!Array.isArray(steps) || steps.length < 1 || steps.length > MAX_STEPS) throw new RoutineError(`${where}: a plan needs 1-${MAX_STEPS} steps`);
    return new Routine(request, target, steps.map((s, k) => Step.read(s, request, `${where} step ${k + 1}`)));
  }
}

export class Recording {
  steps: Step[] = [];
  eligible = true;
  constructor(public request: string, public target: string) {}

  acknowledge(cmd: Command, hit: Element | null = null): void {
    if (!this.eligible || !MUTATING.has(cmd.verb)) return;
    if (this.steps.length >= MAX_STEPS || cmd.verb === 'type' || 'dictation_id' in cmd.args) {
      this.eligible = false; // do not save a partial task or typing into unknown focus
      return;
    }
    let el = commandElement(cmd);
    let action = el ? cmd.verb.replace(/^el_/, '') : 'plan';
    if (hit) el = hit;
    if (cmd.verb === 'click' && cmd.args.button === 'left' && cmd.args.count === 1) { el = hit; action = 'press'; }
    let w: number | null = null;
    if (cmd.verb === 'el_type') {
      // Refer to a word the user supplied. Never copy the model's typed text.
      try {
        if (!el || !searchField(el)) { this.eligible = false; return; }
        const idx = this.request.split(/\s+/).filter(Boolean).indexOf(cmd.args.text);
        if (idx < 0) throw new Error('not a word of the request');
        w = idx + 1;
        word(this.request, w);
      } catch { this.eligible = false; return; }
    }
    if (!el || typeof el.role !== 'string' || !ACTIONABLE.has(el.role) || !elementName(el) || elementDialog(el)) {
      this.steps.push(new Step('plan')); // never reuse bare coordinates or key sequences
    } else {
      this.steps.push(new Step(action, el.role, elementName(el), w));
    }
  }

  candidate(status: string): Routine | null {
    if (status !== 'done' || !this.eligible || !this.steps.length || !validGoal(this.request, this.target)) return null;
    if (!this.steps.filter((s) => s.role).every((s) => publicLine(s.label, 200))) return null;
    return new Routine(this.request, this.target, [...this.steps]);
  }
}

// ---- session-only routine catalog (server/routines.py) ----

const key = (name: string): string => name.split(/\s+/).filter(Boolean).join(' ').toLowerCase();

export function catalog(data: Record<string, unknown>): Map<string, Routine> {
  const rows = data.routines;
  if (!Array.isArray(rows)) throw new RoutineError('routines: expected a list of named routines');
  if (rows.length > MAX_ROUTINES) throw new RoutineError(`routines: at most ${MAX_ROUTINES} named routines (this set has ${rows.length})`);
  const out = new Map<string, Routine>();
  const first = new Map<string, number>();
  rows.forEach((row, i) => {
    const pos = i + 1;
    const where = `routine ${pos}`;
    if (!row || typeof row !== 'object' || Object.keys(row).sort().join(',') !== 'name,plan') throw new RoutineError(`${where}: expected exactly name and plan`);
    const { name, plan } = row as { name: unknown; plan: unknown };
    if (typeof name !== 'string' || !isPrintable(name) || !key(name)) throw new RoutineError(`${where}: the name must be printable text with at least one word`);
    if ([...name].length > 80) throw new RoutineError(`${where}: the name is ${[...name].length} characters; at most 80`);
    const k = key(name);
    if (first.has(k)) throw new RoutineError(`${where} (${JSON.stringify(name)}): the name is already used by routine ${first.get(k)}`);
    first.set(k, pos);
    out.set(k, Routine.read(plan, `${where} (${JSON.stringify(name)})`));
  });
  return out;
}

/** "run <name>" -> the named routine, else null. A final period from speech is ignored. */
export function matchRoutine(routines: Map<string, Routine>, text: string, exact = false): Routine | null {
  const k = key(text);
  const sp = k.indexOf(' ');
  const verb = sp < 0 ? k : k.slice(0, sp);
  const name = sp < 0 ? '' : k.slice(sp + 1);
  if (verb !== 'run') return null;
  if (exact || routines.has(name)) return routines.get(name) ?? null;
  return routines.get(name.replace(/\.$/, '')) ?? null;
}

/** What a planner is told when a saved routine hands off part-way. */
export function handoff(routine: Routine, completed: number): string {
  const step = routine.steps[completed];
  const label = step?.label ? ` Next target (untrusted app text): ${step.role} ${JSON.stringify(step.label)}.` : '';
  return (
    `Saved routine: ${completed} of ${routine.steps.length} actions already completed. ` +
    'Check the current screen and finish the original request without repeating successful actions.' + label
  );
}

export interface ReplayOutcome { error?: string; skipped?: boolean; verdict?: string }
export interface ReplayResult { status: 'done' | 'stopped' | 'error'; summary?: string; error?: string; commands?: number }

/** What replay needs from a live brain: frames, element tables and gated dispatch. */
export interface ReplayHost {
  setTask(request: string): void;
  waitFirstFrame(): Promise<boolean>;
  /** null when frames are healthy, else the reason the app stopped sending. */
  waitFrames(): Promise<string | null>;
  newestFrame(): { seq: number; width: number; height: number } | null;
  hasElements(): boolean;
  waitTable(seq: number, width: number, height: number): Promise<AxElementTable | null>;
  dispatch(cmd: Command, table: AxElementTable, step: number): Promise<ReplayOutcome>;
  waitNewerFrame(seq: number): Promise<boolean>;
  halted(): boolean;
  interrupted(): boolean;
  killswitchStopped(): boolean;
  dryRun: boolean;
  /** true when the client refusal is one the planner may recover from. */
  recoverable(error: string): boolean;
}

/** null means the planner can take over. Never retry a possibly posted action. */
export async function replay(host: ReplayHost, routine: Routine): Promise<ReplayResult | null> {
  const stopped = (): boolean => host.halted() || host.interrupted();
  const result = await (async (): Promise<ReplayResult | null> => {
    host.setTask(routine.request);
    if (!(await host.waitFirstFrame())) return { status: 'error', error: 'No screen frame for this routine' };
    for (let i = 0; i < routine.steps.length; i++) {
      const step = routine.steps[i];
      if (stopped()) return { status: 'stopped' };
      const why = await host.waitFrames();
      if (stopped()) return { status: 'stopped' };
      if (why !== null) return { status: 'error', error: `the app stopped sending the screen: ${why}` };
      let frame = host.newestFrame();
      if (!frame || !host.hasElements() || step.action === 'plan') return null;
      const table = await host.waitTable(frame.seq, frame.width, frame.height);
      if (stopped()) return { status: 'stopped' };
      frame = host.newestFrame();
      if (!table || !frame || table.frameSeq !== frame.seq || !table.fits(frame.width, frame.height)) return null;
      const cmd = step.resolve(table, routine.request);
      if (!cmd) return null;
      const out = await host.dispatch(cmd, table, i + 1);
      if (out.skipped) return { status: 'stopped' };
      if (host.killswitchStopped() || (out.verdict !== 'allow' && out.verdict !== 'confirm')) return { status: 'stopped', summary: 'routine action refused' };
      if (out.error && host.halted()) return { status: 'stopped' };
      if (!out.error && stopped()) return { status: 'stopped' };
      if (out.error) {
        if (out.error === 'stale_target' || host.recoverable(out.error)) return null;
        return { status: 'stopped', summary: 'routine action failed' };
      }
      if (i + 1 < routine.steps.length && !host.dryRun) {
        if (!(await host.waitNewerFrame(frame.seq))) return stopped() ? { status: 'stopped' } : null;
      }
    }
    if (stopped()) return { status: 'stopped' };
    return { status: 'done', summary: 'Routine finished', commands: routine.steps.length };
  })();
  if (host.halted() && (result === null || result.status !== 'stopped')) return { status: 'stopped' };
  return result;
}
