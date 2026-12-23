/**
 * The run loop: plan a turn, act, settle, verify "done", repeat until done,
 * stopped, out of turns or out of time. Ported from walidboulanouar/freefall
 * src/freefall/brain/loop.py Brain._run (MIT; see third_party/freefall/).
 * The collaborators (turn, settle, verifier, repeat tracker, killswitch) are
 * injected; their real implementations live in the sibling modules.
 */
import { blipDelay, nextStep, unreadableReply } from './providers/types.js';

export interface LoopResult {
  status: 'done' | 'stopped' | 'timeout' | 'error' | 'max_turns' | 'asked' | 'unverified';
  summary: string;
  error: string | null;
  turns: number;
  commands: number;
  verifiedP: number | null;
}

export interface RunConfig {
  maxTurns: number;
  maxSeconds: number;
  doneThreshold: number;
  earlyDoneThreshold: number | null;
  verifyDone: boolean;
  dryRun: boolean;
}

export interface RunDeps {
  cfg: RunConfig;
  now: () => number;
  killswitch: { stopped: boolean; reason: string | null };
  /** Plan and act one turn; abort when the signal fires. */
  turn: (turn: number, signal: AbortSignal) => Promise<{ commands: number; stopped: boolean }>;
  /** True when the screen showed no change after the last action. */
  settle: () => Promise<boolean>;
  /** Wait for fresh frames; a string means the app stopped sending them. */
  waitFrames: () => Promise<string | null>;
  earlyDone: () => Promise<number | null>;
  verifyDone: (summary: string) => Promise<number | null>;
  verifyHeld: () => string | null;
  /** Read the ring's change counter (for repeat detection). */
  changes: () => number | null;
  afterRepeat: (changes0: number | null) => boolean;
  feedback: string[];
  /** State written by the dispatcher during a turn. */
  state: {
    doneSummary: string | null;
    said: string[];
    asked: () => boolean;
    lastMutating: boolean;
    turnMutated: boolean;
    refusedTurn: boolean;
    strokeCapped: boolean;
    commandsThisTurn: () => number;
  };
  resetTurn: () => void;
  handleInterrupt?: () => Promise<void>;
  interrupted?: () => boolean;
  sleep?: (s: number) => Promise<void>;
  print?: (msg: string) => void;
  log?: (type: string, fields: Record<string, unknown>) => void;
  cleanup?: (why: string) => Promise<void>;
}

const errText = (e: unknown, limit = 300) => `${(e as Error)?.name ?? 'Error'}: ${String((e as Error)?.message ?? e)}`.slice(0, limit);

export async function runLoop(d: RunDeps): Promise<LoopResult> {
  const print = d.print ?? (() => {});
  const log = d.log ?? (() => {});
  const sleep = d.sleep ?? ((s: number) => new Promise<void>((r) => setTimeout(r, s * 1000)));
  const cfg = d.cfg;
  const result: LoopResult = { status: 'max_turns', summary: '', error: null, turns: 0, commands: 0, verifiedP: null };
  const start = d.now();
  let turn = 0;
  let reread = false;
  let blipRetried = false;
  const st = d.state;

  try {
    while (turn < cfg.maxTurns) {
      if (d.killswitch.stopped) {
        result.status = 'stopped';
        result.summary = d.killswitch.reason ?? 'stopped';
        break;
      }
      if (d.now() - start > cfg.maxSeconds) {
        result.status = 'timeout';
        break;
      }
      if (d.interrupted?.() && d.handleInterrupt) {
        await d.handleInterrupt();
        d.feedback.push('The user interrupted; re-check the screen before acting.');
      }
      const held = await d.waitFrames();
      if (held !== null) {
        result.status = 'error';
        result.error = `the app stopped sending the screen: ${held}`;
        print(`stopped: ${result.error}`);
        break;
      }
      turn += 1;
      const ctrl = new AbortController();
      let early: Promise<number | null> | null = null;
      if (st.turnMutated && !st.refusedTurn && !st.strokeCapped && cfg.earlyDoneThreshold !== null && !cfg.dryRun) {
        early = d.earlyDone();
      }
      d.resetTurn();
      const changes0 = d.changes();
      const feedbackBefore = [...d.feedback];
      const turnTask = d.turn(turn, ctrl.signal);
      turnTask.catch(() => {});
      if (early) {
        const p = await early;
        if (p !== null && cfg.earlyDoneThreshold !== null && p >= cfg.earlyDoneThreshold) {
          ctrl.abort();
          await turnTask.catch(() => {});
          log('early_done', { turn, p });
          result.status = 'done';
          result.verifiedP = p;
          result.summary = `verified complete by step_done (p=${p.toFixed(2)}) without another planner turn`;
          turn -= 1;
          break;
        }
      }
      let n: number;
      try {
        n = (await turnTask).commands;
      } catch (exc) {
        const unreadable = unreadableReply(exc);
        if (unreadable && !reread && st.commandsThisTurn() === 0 && !d.killswitch.stopped) {
          reread = true;
          print(`model reply unreadable (${errText(exc, 200)}); planning this turn once more`);
          log('turn_retry', { turn, error: errText(exc, 500) });
          d.feedback.push(
            'Your last reply could not be read by the model server. Answer in plain command lines only, one per line, with no XML or tool-call markup.',
          );
          turn -= 1;
          continue;
        }
        const wait = blipDelay(exc);
        if (wait !== null && !blipRetried && st.commandsThisTurn() === 0 && !d.killswitch.stopped) {
          blipRetried = true;
          print(`model call failed (${errText(exc, 200)}); trying this turn once more in ${wait} s`);
          log('turn_retry', { turn, error: errText(exc, 500), wait_s: wait });
          await sleep(wait);
          if (d.killswitch.stopped) {
            result.status = 'stopped';
            result.summary = d.killswitch.reason ?? 'stopped';
            break;
          }
          for (const f of feedbackBefore) if (!d.feedback.includes(f)) d.feedback.unshift(f);
          turn -= 1;
          continue;
        }
        result.status = 'error';
        result.error = errText(exc);
        const step = nextStep(exc);
        if (step) result.error = `${step} (the model call failed${blipRetried ? ' after one retry' : ''}: ${errText(exc, 200)})`;
        if (unreadable && reread) {
          result.error = `the model server could not read the model's reply twice in a row, so the task stopped (${errText(exc, 200)}). Try again, or pick another model.`;
        }
        break;
      }
      reread = blipRetried = false;
      result.commands += n;
      if (d.killswitch.stopped) {
        result.status = 'stopped';
        result.summary = d.killswitch.reason ?? 'stopped';
        break;
      }
      if (st.doneSummary === null && st.asked()) {
        result.status = 'asked';
        result.summary = st.said[st.said.length - 1] ?? '';
        log('asked', { turn, said: result.summary });
        break;
      }
      if (st.doneSummary !== null) {
        const summary = st.doneSummary;
        if ((cfg.verifyDone || st.lastMutating) && (await d.settle())) {
          print('done refused: the last action changed nothing on screen');
          log('done_check', { ok: false, reason: 'no visible change after the last action' });
          d.feedback.push(
            'You wrote done, but your last action changed nothing on screen, so it did not take effect. If the task was already complete before it, reply with done alone; otherwise try another way.',
          );
          if (d.afterRepeat(changes0)) break;
          if (turn < cfg.maxTurns) {
            st.doneSummary = null;
            continue;
          }
          result.status = 'unverified';
          result.summary = summary;
          result.error = 'model said done but its last action changed nothing on screen (no turns left)';
          break;
        }
        const p = cfg.verifyDone ? await d.verifyDone(summary) : null;
        result.verifiedP = p;
        if (cfg.verifyDone && !cfg.dryRun && p === null) {
          const h = d.verifyHeld();
          result.status = 'unverified';
          result.summary = summary;
          result.error = h
            ? `model said done but the app held the screen until the deadline (${h}), so it was not checked`
            : 'model said done but step_done returned no verdict';
          break;
        }
        if (p !== null && p < cfg.doneThreshold) {
          if (!cfg.dryRun && d.afterRepeat(changes0)) break;
          if (!cfg.dryRun && turn < cfg.maxTurns) {
            print(`not done yet: step_done p=${p.toFixed(2)} < ${cfg.doneThreshold}, continuing`);
            d.feedback.push(`Verifier thinks the task is not done yet (p=${p.toFixed(2)}). Check the screen and continue.`);
            st.doneSummary = null;
            continue;
          }
          const why = cfg.dryRun ? 'dry-run: the screen never changes' : 'no turns left';
          result.status = 'unverified';
          result.summary = summary;
          result.error = `model said done but step_done p=${p.toFixed(2)} < ${cfg.doneThreshold} (the latest screenshot does not show the claimed effect; ${why})`;
          break;
        }
        result.status = 'done';
        result.summary = summary;
        break;
      }
      await d.settle();
      if (d.afterRepeat(changes0)) break;
    }
  } catch (e) {
    await d.cleanup?.('run ended with an error or a cancel');
    throw e;
  }
  result.turns = turn;
  await d.cleanup?.(`run ended: ${result.status}`);
  log('run_done', { status: result.status, summary: result.summary, turns: turn, commands: result.commands, error: result.error });
  return result;
}
