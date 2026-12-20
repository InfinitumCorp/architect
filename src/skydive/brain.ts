/**
 * Session/agent loop: stream a planner's reply, parse each line as it completes,
 * gate it, run it through an executor, and report back until the task is done.
 * Ported in structure and rules from walidboulanouar/freefall
 * src/freefall/brain/loop.py (MIT): Guide never acts, dry-run is the default,
 * refused turns end the run as "stuck" after REFUSED_TURNS_LIMIT, drawing
 * strokes are capped per turn, held input is always released, and a run that
 * posts real input holds the acting lock.
 *
 * Differences: screen capture, accessibility tables, the step-done verifier, the
 * pointer lane and the hold/replan watchers are the client's job in this port
 * (the planner is handed the executor's feedback strings instead).
 */
import { acting as withActing } from './acting.js';
import {
  Command, GUIDE_VERBS, LineParser, MAX_STROKES_PER_TURN, MAX_STROKE_POINTS, MUTATING, NORM1000, PIXELS, Parsed,
  CoordinateSpace, ElementTable, asWritten, isCommand,
} from './commands.js';
import { Decision, Gate } from './gate.js';
import { KillSwitch } from './killswitch.js';
import { redact } from './redact.js';
import { Delta, StreamGuard } from './streamGuard.js';

export const REFUSED_TURNS_LIMIT = 3;
export const REFUSED_STUCK = 'every line was refused';

export type Mode = 'dry-run' | 'background' | 'drive' | 'guide';
export type RunStatus = 'done' | 'asked' | 'max_turns' | 'timeout' | 'stopped' | 'stuck' | 'error';

export interface RunResult {
  status: RunStatus;
  summary: string;
  turns: number;
  commands: number;
  error: string | null;
  executed: string[];
  refused: string[];
}

export interface PlanRequest {
  task: string;
  turn: number;
  feedback: string[];
  width: number;
  height: number;
}
/** A planner: yields text deltas (plain strings, or positioned Deltas) for one turn. */
export type Planner = (req: PlanRequest) => AsyncIterable<string | Delta>;

export interface ExecResult {
  ok: boolean;
  detail?: string;
}
/** Where commands land. Dry-run executors only record; live ones post input. */
export interface CommandSink {
  execute(cmd: Command): Promise<ExecResult>;
  /** Let go of every held key and button; returns what was released. */
  releaseAll(): string[];
}

/** Dry-run sink: plans every command, posts nothing (the protocol default). */
export class DryRunSink implements CommandSink {
  readonly planned: string[] = [];
  private held = new Set<string>();
  async execute(cmd: Command): Promise<ExecResult> {
    this.planned.push(cmd.raw);
    if (cmd.verb === 'hold') this.held.add(cmd.args.key === 'mouse' ? `mouse:${cmd.args.button}` : cmd.args.key);
    if (cmd.verb === 'release') {
      if (cmd.args.key === 'all') this.held.clear();
      else this.held.delete(cmd.args.key === 'mouse' ? `mouse:${cmd.args.button}` : cmd.args.key);
    }
    return { ok: true, detail: 'dry-run' };
  }
  releaseAll(): string[] {
    const out = [...this.held];
    this.held.clear();
    return out;
  }
}

export interface BrainConfig {
  mode?: Mode;
  maxTurns?: number;
  maxSeconds?: number;
  width?: number;
  height?: number;
  space?: CoordinateSpace;
  /** Home dir for the acting lock (tests); defaults to the user's home. */
  lockHome?: string;
  /** Asked for each `confirm` verdict in a live mode; a missing answer is "no". Dry-run reports "would ask". */
  confirm?: (cmd: Command, decision: Decision) => Promise<boolean>;
  elements?: ElementTable | null;
  log?: (line: string) => void;
}

const isHeldOrRelease = (c: Command) => c.verb === 'hold' || c.verb === 'release';

export class Brain {
  readonly mode: Mode;
  readonly killswitch: KillSwitch;
  private readonly cfg: Required<Pick<BrainConfig, 'maxTurns' | 'maxSeconds' | 'width' | 'height' | 'space'>> & BrainConfig;
  private readonly log: (line: string) => void;
  /** Tasks the planner added or finished with `task` lines. */
  readonly tasks: Array<{ id: number; text: string; done: boolean; active: boolean }> = [];
  readonly notes: string[] = [];
  readonly said: string[] = [];

  constructor(
    private readonly planner: Planner,
    private readonly sink: CommandSink,
    private readonly gate: Gate = new Gate(),
    cfg: BrainConfig = {},
    killswitch: KillSwitch = new KillSwitch(),
  ) {
    this.mode = cfg.mode ?? 'dry-run';
    this.cfg = { maxTurns: 20, maxSeconds: 600, width: 1280, height: 800, space: PIXELS, ...cfg };
    this.killswitch = killswitch;
    this.log = cfg.log ?? (() => {});
  }

  get guide(): boolean {
    return this.mode === 'guide';
  }
  get dryRun(): boolean {
    return this.mode === 'dry-run';
  }

  /** Guide mode never acts: true for every line it does not allow. */
  refuses(cmd: Command): boolean {
    return this.guide && !GUIDE_VERBS.has(cmd.verb);
  }

  /** The acting lock is held only when this brain posts real input (not Dry-run, not Guide). */
  private posts(): boolean {
    return !this.dryRun && !this.guide;
  }

  async run(task: string): Promise<RunResult> {
    if (!this.posts()) return this.runInner(task);
    return withActing(() => this.runInner(task), this.cfg.lockHome);
  }

  private async runInner(task: string): Promise<RunResult> {
    this.tasks.push({ id: 1, text: task, done: false, active: true });
    const result: RunResult = { status: 'max_turns', summary: '', turns: 0, commands: 0, error: null, executed: [], refused: [] };
    const start = Date.now();
    let refusedTurns = 0;
    const feedback: string[] = [];
    try {
      while (result.turns < this.cfg.maxTurns) {
        if (this.killswitch.stopped) {
          result.status = 'stopped';
          result.summary = this.killswitch.reason ?? 'stopped';
          break;
        }
        if ((Date.now() - start) / 1000 > this.cfg.maxSeconds) {
          result.status = 'timeout';
          break;
        }
        result.turns++;
        let turn: TurnOutcome;
        try {
          turn = await this.turn(task, result.turns, feedback.splice(0), result);
        } catch (e) {
          result.status = 'error';
          result.error = redact(e instanceof Error ? e.message : String(e));
          break;
        }
        result.commands += turn.ran;
        if (turn.stopped) {
          result.status = 'stopped';
          result.summary = this.killswitch.reason ?? 'stopped';
          break;
        }
        if (turn.done !== null) {
          result.status = 'done';
          result.summary = turn.done;
          break;
        }
        if (turn.guard) feedback.push(`The reply could not be trusted (${turn.guard}); look at the screen again.`);
        if (turn.refused > 0 && turn.ran === 0) {
          refusedTurns++;
          if (refusedTurns >= REFUSED_TURNS_LIMIT) {
            result.status = 'stuck';
            result.summary = REFUSED_STUCK;
            break;
          }
        } else {
          refusedTurns = 0;
        }
        feedback.push(...turn.feedback);
      }
    } finally {
      const released = this.sink.releaseAll();
      if (released.length) this.log(`released held input: ${released.join(' ')}`);
    }
    return result;
  }

  private async turn(task: string, n: number, feedback: string[], result: RunResult): Promise<TurnOutcome> {
    const out: TurnOutcome = { ran: 0, refused: 0, done: null, stopped: false, feedback: [], guard: null };
    const parser = new LineParser(this.cfg.width, this.cfg.height, this.cfg.space, this.cfg.elements ?? null);
    const guard = new StreamGuard();
    let strokes = 0;
    let strokePoints = 0;
    let holdingMouse = false;
    let refusedTurn = false;

    const handle = async (p: Parsed): Promise<boolean> => {
      if (!isCommand(p)) {
        out.refused++;
        out.feedback.push(`${p.raw}: ${p.reason}`);
        return true;
      }
      if (this.killswitch.stopped) {
        out.stopped = true;
        return false;
      }
      // After a refusal the rest of the turn is skipped, except lines that let go of held input.
      const letsGo = p.verb === 'release';
      if (refusedTurn && !letsGo) {
        out.refused++;
        result.refused.push(p.raw);
        return true;
      }
      if (this.refuses(p)) {
        refusedTurn = true;
        out.refused++;
        result.refused.push(p.raw);
        out.feedback.push(`${asWritten(p)}: Guide mode only explains and points; it never acts.`);
        return true;
      }
      // Mouse drawing cap: strokes and points while the button is held.
      if (p.verb === 'drag' || (p.verb === 'hold' && p.args.key === 'mouse')) {
        strokes++;
        if (p.verb === 'hold') holdingMouse = true;
        if (strokes > MAX_STROKES_PER_TURN) {
          refusedTurn = true;
          out.refused++;
          out.feedback.push(`stroke limit: at most ${MAX_STROKES_PER_TURN} strokes per turn`);
          return true;
        }
      } else if (p.verb === 'move' && holdingMouse) {
        strokePoints++;
        if (strokePoints > MAX_STROKE_POINTS) {
          refusedTurn = true;
          out.refused++;
          out.feedback.push(`stroke limit: at most ${MAX_STROKE_POINTS} points while the button is held`);
          return true;
        }
      } else if (p.verb === 'release' && p.args.key === 'mouse') {
        holdingMouse = false;
      }

      switch (p.verb) {
        case 'say':
          this.said.push(p.args.text);
          return true;
        case 'note':
          this.notes.push(p.args.text);
          return true;
        case 'done':
          out.done = p.args.text || '';
          return false;
        case 'task':
          this.task(p);
          return true;
        case 'wait':
          await new Promise((r) => setTimeout(r, Math.min(p.args.ms, 50)));
          return true;
        default:
          break;
      }

      if (MUTATING.has(p.verb) || isHeldOrRelease(p)) {
        const decision = await this.gate.check(p);
        if (decision.verdict === 'deny') {
          refusedTurn = true;
          out.refused++;
          result.refused.push(p.raw);
          out.feedback.push(`${asWritten(p)}: denied (${decision.reason}).`);
          return true;
        }
        if (decision.verdict === 'confirm') {
          if (this.dryRun) {
            out.feedback.push(`dry-run: would ask before ${asWritten(p)} (${decision.reason})`);
          } else {
            const ok = this.cfg.confirm ? await this.cfg.confirm(p, decision).catch(() => false) : false;
            if (!ok) {
              refusedTurn = true;
              out.refused++;
              result.refused.push(p.raw);
              out.feedback.push(`${asWritten(p)}: the user did not allow it (${decision.reason}).`);
              return true;
            }
          }
        }
      }
      const res = await this.sink.execute(p);
      if (!res.ok) {
        out.feedback.push(`${asWritten(p)} failed: ${res.detail ?? 'unknown error'}`);
        return true;
      }
      out.ran++;
      result.executed.push(p.raw);
      return true;
    };

    const stream = this.planner({ task, turn: n, feedback, width: this.cfg.width, height: this.cfg.height });
    let go = true;
    for await (const chunk of stream) {
      if (!go) break;
      const text = guard.feed(chunk);
      if (guard.diverged) {
        out.guard = guard.diverged;
        break;
      }
      for (const p of parser.feed(text)) {
        go = await handle(p);
        if (!go) break;
      }
    }
    if (go && !out.guard) {
      for (const p of parser.flush()) {
        go = await handle(p);
        if (!go) break;
      }
    }
    return out;
  }

  private task(p: Command): void {
    const a = p.args;
    if (a.op === 'add') {
      this.tasks.forEach((t) => (t.active = false));
      this.tasks.push({ id: this.tasks.length + 1, text: a.text, done: false, active: true });
    } else {
      const t = this.tasks.find((x) => x.id === a.id);
      if (!t) return;
      if (a.op === 'activate') {
        this.tasks.forEach((x) => (x.active = false));
        t.active = true;
      } else {
        t.done = true;
        t.active = false;
      }
    }
  }
}

interface TurnOutcome {
  ran: number;
  refused: number;
  done: string | null;
  stopped: boolean;
  feedback: string[];
  guard: string | null;
}

export { NORM1000 };
