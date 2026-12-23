/**
 * One planner turn: stream the model's reply, parse complete command lines as
 * they arrive and dispatch them in order while the model is still writing.
 * Ported from walidboulanouar/freefall src/freefall/brain/loop.py
 * Brain._turn (MIT; see third_party/freefall/). The dispatch queue, the
 * "done ends the turn" rule, rejected-line feedback and interrupt handling
 * follow the source; the replan watcher and the per-command gate assessment
 * are injected.
 */
import { LineParser, MUTATING, type Command } from './commands.js';
import { ActionTiming } from './clock.js';
import type { SessionClock } from './clock.js';
import type { Dispatcher, DFrame } from './dispatcher.js';
import type { Message, Provider } from './providers/types.js';
import type { Frame } from './providers/types.js';
import { StreamGuard } from './streamGuard.js';

export interface TurnDeps {
  provider: Provider;
  dispatcher: Dispatcher;
  clock: SessionClock;
  messages: Message[];
  frames: Frame[];
  frame: DFrame;
  parser: LineParser;
  turn: number;
  /** Time the request left, session seconds. */
  requestT: number;
  /** Observation time of the frame the model saw. */
  obsT: number;
  maxTokens?: number;
  dryRun?: boolean;
  isStopped: () => boolean;
  /** Start the gate's risk assessment as soon as a line is complete. */
  assess?: (cmd: Command) => Promise<unknown>;
  /** Overlapped replan check; aborted when the turn ends. */
  replanWatch?: (signal: AbortSignal) => Promise<void>;
  /** App-response watcher for a mutating command (fills clocks only). */
  watchApp?: (t: ActionTiming) => Promise<void>;
  print?: (msg: string) => void;
  log?: (type: string, fields: Record<string, unknown>) => void;
}

export interface TurnResult {
  commands: number;
  stopped: boolean;
  text: string;
  mutated: boolean;
  /** Pending app-response watchers: they outlive the turn. */
  watchers: Promise<void>[];
}

export async function runTurn(d: TurnDeps): Promise<TurnResult> {
  const print = d.print ?? (() => {});
  const log = d.log ?? (() => {});
  const ctrl = new AbortController();
  const watchers: Promise<void>[] = [];
  const textParts: string[] = [];
  let nCmds = 0;
  let doneQueued = false;
  let mutated = false;
  let stopped = false;
  let chain: Promise<void> = Promise.resolve();
  let chainError: unknown = null;

  const handle = (parsed: ReturnType<LineParser['feed']>, now: number, ls: number | null) => {
    for (const p of parsed) {
      if (doneQueued) {
        print(`ignored after done: ${p.raw}`);
        log('after_done', { turn: d.turn, raw: p.raw });
        continue;
      }
      if (!('verb' in p)) {
        print(`rejected: ${JSON.stringify(p.raw)} (${p.reason})`);
        d.dispatcher.feedback.push(`rejected ${JSON.stringify(p.raw)}: ${p.reason}`);
        log('rejected', { raw: p.raw, reason: p.reason });
        continue;
      }
      nCmds += 1;
      const t = new ActionTiming({
        turn: d.turn, index: nCmds, command: p.raw, frameT: d.obsT, requestT: d.requestT,
        lineStartT: ls ?? now, lineDoneT: now,
      });
      print(`cmd ${d.turn}.${nCmds}  ${p.raw}`);
      const assessment = d.assess ? d.assess(p) : null;
      assessment?.catch(() => {});
      chain = chain.then(async () => {
        if (chainError) return;
        try {
          await d.dispatcher.dispatch(p, t, d.frame, assessment);
          if (MUTATING.has(p.verb) && t.extra.verdict !== 'deny') mutated = true;
          if (!d.dryRun && MUTATING.has(p.verb) && d.watchApp) watchers.push(d.watchApp(t).catch(() => {}));
        } catch (e) {
          chainError = e;
        }
      });
      if (p.verb === 'done') doneQueued = true;
    }
  };

  const replan = d.replanWatch ? d.replanWatch(ctrl.signal).catch(() => {}) : null;
  const guard = new StreamGuard();
  const stream = d.provider.stream(d.messages, { images: d.frames, maxTokens: d.maxTokens, signal: ctrl.signal });
  let lineStart: number | null = null;
  try {
    for await (const raw of stream) {
      const chunk = guard.feed(raw);
      if (!chunk) continue;
      const now = d.clock.now();
      textParts.push(chunk);
      if (d.isStopped()) {
        stopped = true;
        break;
      }
      if (lineStart === null && chunk.trim()) lineStart = now;
      if (chunk.includes('\n')) {
        handle(d.parser.feed(chunk), now, lineStart);
        lineStart = d.parser.buffer.trim() ? now : null;
      } else {
        d.parser.feed(chunk);
      }
    }
    if (!stopped) handle(d.parser.flush(), d.clock.now(), lineStart);
    await chain;
    if (chainError) throw chainError;
  } catch (e) {
    print(`provider error: ${(e as Error).name}: ${String((e as Error).message).slice(0, 300)}`);
    log('provider_error', { error: String((e as Error).message).slice(0, 500) });
    ctrl.abort();
    await chain.catch(() => {});
    throw e;
  } finally {
    ctrl.abort();
    if (replan) await replan;
  }
  const pt = d.provider.timing;
  log('turn_done', {
    turn: d.turn, commands: nCmds, text: textParts.join(''), prose: d.parser.prose.slice(-5),
    ttft_ms: pt.firstTokenAt !== null ? pt.firstTokenAt - pt.requestStart : null,
    input_tokens: pt.inputTokens, output_tokens: pt.outputTokens,
  });
  if (nCmds === 0) {
    d.dispatcher.feedback.push('Your last reply had no valid command lines. Reply with commands only.');
    if (d.parser.prose.length) print(`model prose (ignored): ${JSON.stringify(d.parser.prose[d.parser.prose.length - 1].slice(0, 160))}`);
  }
  return { commands: nCmds, stopped, text: textParts.join(''), mutated, watchers };
}
