/**
 * Decider contract: bounded, typed judgments answered by a fast backend.
 * Ported from walidboulanouar/freefall src/freefall/decide/base.py (MIT).
 *
 * Backends: OpenAI Decisions (`openai:<model>`), Gemini Decisions
 * (`gemini-decision[:<model>]`), structured output on any provider
 * (`structured:<provider spec>`), TypeSafe Jev (`jev:...`), Nemotron Decision
 * on your own server (`nemotron[:<model>]`), and the offline `local`
 * heuristic decider.
 */
import type { Frame } from '../providers/types.js';

export type QuestionKind = 'predicate' | 'choice' | 'score';

export interface Question {
  name: string;
  kind: QuestionKind;
  instructions: string;
  /** for choice */
  options?: string[] | null;
  /** for score (2-10) */
  levels?: number | null;
}

export interface Answer {
  name: string;
  kind: string;
  probability?: number | null;
  choice?: string | null;
  probabilities?: Record<string, number> | null;
  score?: number | null;
  latencyMs: number;
  backend: string;
  confidence?: number | null;
}

export interface DecideOptions {
  text?: string;
  images?: readonly Frame[];
  state?: Record<string, unknown> | null;
}

export interface Decider {
  name: string;
  /** Text-only backends set this so the safety gate keeps its offline floor. */
  textOnly?: boolean;
  decide(questions: Question[], opts?: DecideOptions): Promise<Answer[]>;
}

/**
 * The backend answered, but with nothing usable: an error status, no JSON, an
 * empty or incomplete answer set, a wrong type or an out-of-range value.
 * Unlike an unreachable backend, this fails closed: the safety gate asks
 * instead of falling back to the offline check. Never carries the reply body.
 */
export class MalformedDecision extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MalformedDecision';
  }
}

/** The five standard questions (identical instructions for every backend). */
export function addressedToAgent(): Question {
  return {
    name: 'addressed_to_agent',
    kind: 'predicate',
    instructions:
      'Is this transcript chunk a request or instruction addressed to the computer ' +
      'assistant (as opposed to background talk, a phone call, or the user talking ' +
      'to someone else)?',
  };
}

export function target(options: string[]): Question {
  return {
    name: 'target',
    kind: 'choice',
    instructions:
      "The user referred to something on screen (for example 'this' or 'that'). " +
      'Which candidate element do they most likely mean?',
    options,
  };
}

export function stepDone(): Question {
  return {
    name: 'step_done',
    kind: 'predicate',
    instructions: 'Looking at the latest screenshot, has the expected effect described in the text happened?',
  };
}

export function risk(levels = 5): Question {
  return {
    name: 'risk',
    kind: 'score',
    instructions:
      'Is executing this computer action right now irreversible and high-risk? High ' +
      'only for: sending a message, email or post (pressing Send, or Return in a ' +
      'message box), deleting files or data, purchases and payments, entering a ' +
      'password or other credentials. Everything else is low, even when it changes ' +
      'something: opening, navigating, scrolling, typing into ordinary fields, ' +
      'editing a draft, saving, closing or quitting an app, dragging, copying, pasting.',
    levels,
  };
}

export function needsReplan(): Question {
  return {
    name: 'needs_replan',
    kind: 'predicate',
    instructions:
      'Given the latest screenshot and the plan in the text, is the plan stale ' +
      '(the screen changed in a way that makes the remaining steps wrong, e.g. a ' +
      'dialog, error, login wall or a different app appeared)?',
  };
}
