/**
 * One-command dispatch for the planner loop. Ported from
 * walidboulanouar/freefall src/freefall/brain/loop.py (MIT; see
 * third_party/freefall/): Brain._dispatch, _point, _report, _finish_timing,
 * _task_cmd, _inspect (crop is injected: no image library is bundled).
 */
import { asWritten, Command, isCommand, MUTATING, parseLine } from './commands.js';
import type { ActionTiming } from './clock.js';
import { ActionTiming as Timing } from './clock.js';
import type { SessionClock } from './clock.js';
import type { ExecResult } from './act/executor.js';
import type { TurnRules } from './turnRules.js';
import type { PlanTracker } from './planTracker.js';
import type { RepeatTracker } from './frameChange.js';
import type { TaskStore } from './tasks.js';

export interface DFrame {
  t: number;
  width: number;
  height: number;
  jpeg?: Uint8Array;
}

export interface DVerdict {
  action: 'allow' | 'confirm' | 'deny';
  reason?: string;
  risk?: number | null;
  decisionMs?: number | null;
  backend?: string | null;
}

export interface DGate<A = unknown> {
  assess(cmd: Command, frame: DFrame, context: string, under: string): Promise<A>;
  finalize(cmd: Command, assessment: A): Promise<DVerdict>;
}

export interface DPointResult {
  status: string;
  detail?: string;
  summary(): string;
  steps?: number;
  lines?: string[];
}

export interface DPointer {
  name: string;
  point(
    instruction: string,
    opts: { dispatch: (line: string) => Promise<boolean>; shouldStop: () => boolean; stopAfterPress: boolean },
  ): Promise<DPointResult>;
}

export interface DispatcherDeps {
  clock: SessionClock;
  rules: TurnRules;
  plan: PlanTracker;
  repeats: RepeatTracker;
  tasks: TaskStore;
  gate: DGate;
  execute: (cmd: Command, frame: DFrame) => Promise<ExecResult>;
  pointer?: DPointer | null;
  task: string;
  dryRun?: boolean;
  checkSteps?: boolean;
  showEvents?: boolean;
  isStopped: () => boolean;
  print?: (msg: string) => void;
  log?: (type: string, fields: Record<string, unknown>) => void;
  newestFrame?: () => DFrame | null;
  verifyStep?: (cmd: Command, frame: DFrame) => Promise<boolean>;
  /** Crop a region of a frame; returns a note for the next turn's feedback. */
  inspect?: (cmd: Command, frame: DFrame) => string;
}

export class Dispatcher {
  confirmed: string[] = [];
  feedback: string[] = [];
  said: string[] = [];
  timings: ActionTiming[] = [];
  turnVerbs = new Set<string>();
  doneSummary: string | null = null;
  opened: string | null = null;
  showed = false;
  inspected = false;
  repeatBlocked = 0;
  checkedStepFailed = false;
  lastDispatchT: number | null = null;
  private readonly print: (m: string) => void;
  private readonly log: (t: string, f: Record<string, unknown>) => void;

  constructor(private readonly d: DispatcherDeps) {
    this.print = d.print ?? (() => {});
    this.log = d.log ?? (() => {});
  }

  private finishTiming(t: ActionTiming): void {
    this.timings.push(t);
    const outcome: Record<string, unknown> = {};
    for (const k of ['verdict', 'reason', 'error']) if (k in t.extra) outcome[k] = t.extra[k];
    this.log('action', { turn: t.turn, index: t.index, command: t.command, ...outcome });
  }

  private skip(cmd: Command, t: ActionTiming, why: string, verdict = 'deny'): void {
    t.dispatchedT = this.d.clock.now();
    t.extra.verdict = verdict;
    this.confirmed.push(`${asWritten(cmd)} (skipped: ${why})`);
    this.finishTiming(t);
  }

  taskCmd(cmd: Command): void {
    const { op, text, id } = cmd.args;
    if (op === 'add') {
      const t = this.d.tasks.add(text);
      this.feedback.push(`task #${t.id} added (${t.status})`);
    } else if (op === 'activate') {
      this.feedback.push(`task #${id} ${this.d.tasks.activate(id) ? 'activated' : 'not found'}`);
    } else if (op === 'done') {
      this.feedback.push(`task #${id} ${this.d.tasks.done(id) ? 'done' : 'not found'}`);
    }
  }

  report(res: ExecResult, verdict: DVerdict, t: ActionTiming): void {
    let gate: string = verdict.action;
    if (verdict.risk != null) {
      gate += ` risk=${verdict.risk.toFixed(2)} (${verdict.backend}, ${(verdict.decisionMs ?? 0).toFixed(0)} ms)`;
    }
    if (verdict.action === 'confirm') gate += ` [${verdict.reason}]`;
    const evs = res.events.filter((e) => (e as any).kind !== 'sleep').map((e) => (e as any).describe?.() ?? String((e as any).kind)).join(' ');
    if (this.d.showEvents && evs) this.print(`  ${this.d.dryRun ? 'would post' : 'posted'}: ${evs}`);
    this.print(`  gate: ${gate} | ${t.format()}`);
  }

  async dispatch(cmd0: Command, t: ActionTiming, frame: DFrame, assessment: Promise<unknown> | null = null): Promise<void> {
    const d = this.d;
    let cmd = cmd0;
    if (d.isStopped()) {
      this.confirmed.push(`${asWritten(cmd)} (skipped: interrupted)`);
      return;
    }
    if (this.checkedStepFailed) {
      this.skip(cmd, t, 'the previous step was not verified');
      return;
    }
    this.turnVerbs.add(cmd.verb);
    if (d.rules.refuses(cmd)) {
      const note = d.rules.refuse(cmd);
      t.dispatchedT = d.clock.now();
      t.extra.verdict = 'deny';
      this.confirmed.push(note.confirmed);
      if (note.feedback) this.feedback.push(note.feedback);
      if (note.print) this.print(note.print);
      if (note.logType) this.log(note.logType, note.logFields ?? {});
      this.finishTiming(t);
      return;
    }
    if (MUTATING.has(cmd.verb) && d.repeats.repeats(asWritten(cmd))) {
      this.repeatBlocked += 1;
      this.skip(cmd, t, 'the same action already ran in the last two turns');
      this.print(`  SKIPPED ${cmd.raw}: repeated`);
      this.log('repeat_skipped', { line: cmd.raw });
      return;
    }
    this.showed = true;
    if (cmd.verb === 'inspect') this.inspected = true;
    cmd = d.plan.snap(cmd);
    if (cmd.verb === 'point') {
      await this.point(cmd, t, frame);
      return;
    }
    if (cmd.verb === 'note') d.tasks.note(cmd.args.text);
    else if (cmd.verb === 'task') this.taskCmd(cmd);
    else if (cmd.verb === 'say') {
      this.print(`say: "${cmd.args.text}"`);
      this.said.push(cmd.args.text);
    } else if (cmd.verb === 'answer' || cmd.verb === 'el_answer') {
      this.print(`answer: ${cmd.args.text.length} chars`);
      this.said.push(cmd.args.text);
    } else if (cmd.verb === 'inspect') {
      if (d.inspect) this.feedback.push(d.inspect(cmd, frame));
    } else if (cmd.verb === 'done') this.doneSummary = cmd.args.text || 'done';

    const a = assessment ?? d.gate.assess(cmd, frame, `Task: ${d.task}\nRecent: ${this.confirmed.slice(-4).join('; ')}`, d.plan.under(cmd));
    const verdict = await d.gate.finalize(cmd, await a);
    t.extra.verdict = verdict.action;
    if (verdict.risk != null) {
      t.extra.risk = Math.round(verdict.risk * 1000) / 1000;
      t.extra.risk_ms = Math.round((verdict.decisionMs ?? 0) * 10) / 10;
      t.extra.risk_backend = verdict.backend;
    }
    if (verdict.action === 'deny') {
      t.extra.reason = verdict.reason;
      t.dispatchedT = d.clock.now();
      this.confirmed.push(`${asWritten(cmd)} (denied: ${verdict.reason})`);
      this.print(`  DENIED ${cmd.raw}: ${verdict.reason}`);
      this.finishTiming(t);
      return;
    }
    const res = await d.execute(cmd, frame);
    t.dispatchedT = res.postedT ?? d.clock.now();
    if (MUTATING.has(cmd.verb)) this.lastDispatchT = t.dispatchedT;
    let status = res.error === null ? 'ok' : `error: ${res.error}`;
    if (d.dryRun && res.events.length) status = 'ok, simulated';
    if (verdict.action === 'confirm' && d.dryRun) status += ', would ask user';
    this.confirmed.push(`${asWritten(cmd)} (${status})`);
    this.report(res, verdict, t);
    if (cmd.verb === 'open' && res.error === null) this.opened = cmd.args.text;
    if (d.checkSteps && !d.dryRun && MUTATING.has(cmd.verb) && res.error === null && d.verifyStep) {
      if (!(await d.verifyStep(cmd, frame))) this.confirmed[this.confirmed.length - 1] += ', step not verified';
    }
    if (res.error) {
      t.extra.error = res.error;
      this.feedback.push(`${asWritten(cmd)} failed: ${res.error}`);
    }
    this.finishTiming(t);
  }

  async point(cmd: Command, t: ActionTiming, frame: DFrame): Promise<void> {
    const d = this.d;
    t.extra.verdict = 'allow';
    if (!d.pointer) {
      t.dispatchedT = d.clock.now();
      t.extra.error = 'no_pointer';
      this.confirmed.push(`${cmd.raw} (error: no pointer lane)`);
      this.feedback.push(
        'point is unavailable here: it needs a pointer lane and a client with a target app. Use click/move/scroll lines instead.',
      );
      this.finishTiming(t);
      return;
    }
    let sub = 0;
    const dispatch = async (line: string): Promise<boolean> => {
      if (d.isStopped()) return false;
      const f = d.newestFrame?.() ?? frame;
      const p = parseLine(line, { width: f.width, height: f.height });
      if (!p || !isCommand(p) || p.verb === 'point') return false;
      sub += 1;
      const now = d.clock.now();
      const st = new Timing({
        turn: t.turn, index: t.index, command: `${line}  [point ${sub}]`,
        frameT: f.t, requestT: now, headersT: now, lineStartT: now, lineDoneT: now,
      });
      this.print(`  point -> ${line}`);
      await this.dispatch(p, st, f);
      const last = this.timings[this.timings.length - 1];
      return last === st && st.extra.verdict !== 'deny' && !st.extra.error;
    };
    const instruction: string = cmd.args.text;
    this.print(`point: ${JSON.stringify(instruction)} -> ${d.pointer.name}`);
    const result = await d.pointer.point(instruction, {
      dispatch,
      shouldStop: () => d.isStopped(),
      stopAfterPress: !!d.dryRun,
    });
    t.dispatchedT = d.clock.now();
    const summary = result.summary();
    this.print(`  ${summary}`);
    this.confirmed.push(`${cmd.raw} (${summary})`);
    if (result.status !== 'done' && result.status !== 'pressed') {
      this.feedback.push(`${cmd.raw} ended: ${result.status} ${result.detail ?? ''}`.trim());
    }
    if (result.status === 'error' || result.status === 'stopped') t.extra.error = `point_${result.status}`;
    this.log('point', { instruction, status: result.status, detail: result.detail, steps: result.steps, lines: result.lines });
    this.finishTiming(t);
  }
}
