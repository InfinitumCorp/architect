/**
 * Agent facade: wires the ported Freefall turn (turn.ts) and run loop (run.ts)
 * to a Dispatcher, a provider and an executor. Ported structure from
 * walidboulanouar/freefall src/freefall/brain/loop.py Brain.run (MIT; see
 * third_party/freefall/): each turn sends the task plus the feedback gathered
 * since the last turn, then the loop settles, verifies "done" and repeats.
 */
import { LineParser } from './commands.js';
import { SessionClock } from './clock.js';
import { Dispatcher, type DFrame, type DispatcherDeps } from './dispatcher.js';
import { runLoop, type LoopResult, type RunConfig } from './run.js';
import { runTurn } from './turn.js';
import type { Message, Provider } from './providers/types.js';
import { TurnRules } from './turnRules.js';
import { PlanTracker } from './planTracker.js';
import { RepeatTracker } from './frameChange.js';
import { TaskStore } from './tasks.js';

export interface AgentOptions {
  task: string;
  provider: Provider;
  gate: DispatcherDeps['gate'];
  execute: DispatcherDeps['execute'];
  /** Latest screen frame; called once per turn. */
  frame: () => DFrame | Promise<DFrame>;
  system?: string;
  cfg?: Partial<RunConfig>;
  clock?: SessionClock;
  tasks?: TaskStore;
  killswitch?: { stopped: boolean; reason: string | null };
  /** True when the last action changed nothing on screen. */
  settle?: () => Promise<boolean>;
  verifyDone?: (summary: string) => Promise<number | null>;
  changes?: () => number | null;
  sleep?: (s: number) => Promise<void>;
  print?: (m: string) => void;
  log?: (t: string, f: Record<string, unknown>) => void;
  cleanup?: (why: string) => Promise<void>;
}

export const DEFAULT_RUN_CONFIG: RunConfig = {
  maxTurns: 30, maxSeconds: 600, doneThreshold: 0.5, earlyDoneThreshold: null, verifyDone: false, dryRun: false,
};

export interface AgentRun {
  result: LoopResult;
  dispatcher: Dispatcher;
  messages: Message[];
}

export async function runAgent(o: AgentOptions): Promise<AgentRun> {
  const cfg: RunConfig = { ...DEFAULT_RUN_CONFIG, ...o.cfg };
  const clock = o.clock ?? new SessionClock();
  const rules = new TurnRules({});
  const repeats = new RepeatTracker();
  const killswitch = o.killswitch ?? { stopped: false, reason: null };
  const dispatcher = new Dispatcher({
    clock, rules, plan: new PlanTracker(), repeats, tasks: o.tasks ?? new TaskStore(':memory:'),
    gate: o.gate, execute: o.execute, task: o.task, dryRun: cfg.dryRun, isStopped: () => killswitch.stopped,
    print: o.print, log: o.log,
  });
  const messages: Message[] = [];
  if (o.system) messages.push({ role: 'system', content: o.system });
  let turnCommands = 0;
  let turnMutated = false;
  let lastMutating = false;

  const state = {
    get doneSummary() { return dispatcher.doneSummary; },
    set doneSummary(v: string | null) { dispatcher.doneSummary = v; },
    get said() { return dispatcher.said; },
    asked: () => dispatcher.said.length > 0,
    get lastMutating() { return lastMutating; },
    get turnMutated() { return turnMutated; },
    get refusedTurn() { return rules.refusedTurn; },
    get strokeCapped() { return rules.strokeCapped; },
    commandsThisTurn: () => turnCommands,
  };

  const result = await runLoop({
    cfg, now: () => Date.now() / 1000, killswitch,
    turn: async (turn) => {
      const frame = await o.frame();
      const fb = dispatcher.feedback.splice(0);
      const content = turn === 1 && fb.length === 0 ? o.task : `${o.task}\n${fb.join('\n')}`.trim();
      messages.push({ role: 'user', content });
      const requestT = clock.now();
      const parser = new LineParser(frame.width, frame.height);
      const r = await runTurn({
        provider: o.provider, dispatcher, clock, messages, frames: [frame as any], frame, parser, turn,
        requestT, obsT: frame.t, dryRun: cfg.dryRun, isStopped: () => killswitch.stopped, print: o.print, log: o.log,
      });
      turnCommands = r.commands;
      turnMutated = r.mutated;
      if (r.mutated) lastMutating = true;
      messages.push({ role: 'assistant', content: r.text });
      return { commands: r.commands, stopped: r.stopped };
    },
    settle: o.settle ?? (async () => false),
    waitFrames: async () => null,
    earlyDone: async () => null,
    verifyDone: o.verifyDone ?? (async () => null),
    verifyHeld: () => null,
    changes: o.changes ?? (() => null),
    afterRepeat: (c0) => repeats.afterRepeat(c0, (o.changes ?? (() => null))() ?? 0, dispatcher.feedback),
    feedback: dispatcher.feedback,
    state: state as any,
    resetTurn: () => {
      rules.newTurn();
      dispatcher.confirmed.length = 0;
      dispatcher.turnVerbs.clear();
      turnCommands = 0;
      turnMutated = false;
      repeats.startTurn();
    },
    sleep: o.sleep, print: o.print, log: o.log, cleanup: o.cleanup,
  });
  return { result, dispatcher, messages };
}
