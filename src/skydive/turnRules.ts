/**
 * Refusal and drawing-limit rules for one planner turn. Ported from
 * walidboulanouar/freefall src/freefall/brain/loop.py (MIT; see
 * third_party/freefall/): Brain.refuses, _lets_go, _type_too_long, the
 * message side of _refuse, _stroke_limit and _not_run. Pure state machine:
 * the caller supplies held-mouse state and applies the returned notes.
 */
import { asWritten, Command, GUIDE_VERBS, MAX_STROKE_POINTS, MAX_STROKES_PER_TURN } from './commands.js';
import { typeRefusal } from './act/executor.js';
import { globalShortcut, movesFocus, privateDriveShortcut } from './loopRules.js';
import { resolvePlatform } from './platforms.js';

export interface TurnRulesConfig {
  guide?: boolean;
  background?: boolean;
  privateDrive?: boolean;
  appClient?: boolean;
  platform?: string | null;
  /** Backend `max_type_chars`, or null/undefined when unlimited. */
  maxTypeChars?: number | null;
}

export interface RefusalNote {
  confirmed: string;
  feedback?: string;
  print?: string;
  logType?: string;
  logFields?: Record<string, unknown>;
}

export class TurnRules {
  refusedTurn = false;
  releasing = false;
  strokeCapped = false;
  turnStrokes = 0;
  strokePoints = 0;
  /** Where the mouse was pressed, when held by this loop. */
  heldAt: [number, number] | null = null;
  mouseHeld: () => boolean = () => false;

  constructor(readonly cfg: TurnRulesConfig = {}) {}

  newTurn(): void {
    this.refusedTurn = false;
    this.strokeCapped = false;
    this.turnStrokes = 0;
    this.strokePoints = 0;
  }

  private held(): boolean {
    return this.heldAt !== null || this.mouseHeld();
  }

  /** A release that lets go of something: any key, or the mouse while held. */
  letsGo(cmd: Command): boolean {
    if (cmd.verb !== 'release') return false;
    return cmd.args.key !== 'mouse' || this.held();
  }

  typeTooLong(cmd: Command): string | null {
    const limit = this.cfg.maxTypeChars;
    if (cmd.verb !== 'type' || limit === null || limit === undefined) return null;
    return typeRefusal(String(cmd.args.text ?? '').length, limit);
  }

  refuses(cmd: Command): boolean {
    const c = this.cfg;
    if (this.refusedTurn && !c.guide && this.letsGo(cmd)) return false;
    if (c.background && !this.releasing && (this.refusedTurn || globalShortcut(cmd, c.platform))) return true;
    if (c.privateDrive && !this.releasing && (this.refusedTurn || privateDriveShortcut(cmd, c.platform))) return true;
    if (!c.guide && !this.releasing && (this.refusedTurn || this.typeTooLong(cmd) !== null)) return true;
    return !!c.guide && !GUIDE_VERBS.has(cmd.verb);
  }

  /** The note for a refused line; marks the turn refused (first refusal only gets feedback). */
  refuse(cmd: Command): RefusalNote {
    const c = this.cfg;
    const w = asWritten(cmd);
    if (c.guide) {
      return {
        confirmed: `${w} (refused: guide mode never acts)`,
        feedback: `${w} refused: Guide mode never acts. Show it with point, circle or arrow and let the user do it.`,
        print: `  REFUSED ${cmd.raw}: guide mode`,
        logType: 'guide_refused',
        logFields: { line: cmd.raw },
      };
    }
    if (this.refusedTurn) return { confirmed: `${w} (skipped: an earlier line was refused)` };
    this.refusedTurn = true;
    const tooLong = this.typeTooLong(cmd);
    if (tooLong !== null) {
      const n = String(cmd.args.text ?? '').length;
      return {
        confirmed: `type (${n} characters) (refused: too long for one type line)`,
        feedback: `${tooLong} The rest of that turn was skipped.`,
        print: `  REFUSED type of ${n} characters: too long for one type line`,
        logType: 'type_too_long',
        logFields: { chars: n },
      };
    }
    if (c.privateDrive) {
      const why =
        resolvePlatform(c.platform) === 'macos'
          ? 'in Private mode keys go only to the shared app, so system shortcuts (app search, the app switcher) and screenshots do nothing'
          : 'in Private mode system shortcuts and screenshots are not sent';
      return {
        confirmed: `${w} (refused: private mode)`,
        feedback: `${w} refused: ${why}. Work inside the shared app. The rest of that turn was skipped.`,
        print: `  REFUSED ${cmd.raw}: private mode`,
        logType: 'private_refused',
        logFields: { line: cmd.raw },
      };
    }
    const canOpen = c.appClient && resolvePlatform(c.platform) === 'macos';
    const how = canOpen
      ? 'To launch or switch to an app write open "App Name".'
      : 'Work inside the app you are given, or click inside one of its windows.';
    return {
      confirmed: `${w} (refused: background mode)`,
      feedback:
        `${w} refused: in Background mode keys reach only the app in front, so system shortcuts ` +
        `(app search, the app switcher) do nothing. ${how} The rest of that turn was skipped.`,
      print: `  REFUSED ${cmd.raw}: background mode`,
      logType: 'background_refused',
      logFields: { line: cmd.raw },
    };
  }

  /** Why a line may not run under this turn's drawing limits, or null. Call once per line, in order. */
  strokeLimit(cmd: Command): string | null {
    const held = this.held();
    if (this.strokeCapped) {
      if (cmd.verb === 'release' && (cmd.args.key !== 'mouse' || held)) return null;
      return 'an earlier line went past the drawing limit';
    }
    if (cmd.verb === 'drag' || (cmd.verb === 'hold' && cmd.args.key === 'mouse')) {
      if (this.turnStrokes >= MAX_STROKES_PER_TURN) return `more than ${MAX_STROKES_PER_TURN} strokes in one turn`;
      this.turnStrokes += 1;
      if (cmd.verb === 'hold') this.strokePoints = 0;
    } else if (cmd.verb === 'move' && held) {
      if (this.strokePoints >= MAX_STROKE_POINTS) return `more than ${MAX_STROKE_POINTS} move points in one stroke`;
      this.strokePoints += 1;
    }
    return null;
  }

  /** Skip note for a line past a limit (feedback only for the first); null when it may run. */
  skipPastStrokeLimit(cmd: Command): (RefusalNote & { dropFocus: boolean }) | null {
    const why = this.strokeLimit(cmd);
    if (why === null) return null;
    const first = !this.strokeCapped;
    this.strokeCapped = true;
    const w = asWritten(cmd);
    const note: RefusalNote & { dropFocus: boolean } = { confirmed: `${w} (skipped: ${why})`, dropFocus: movesFocus(cmd) };
    if (first) {
      note.feedback =
        `${w} and the rest of that turn were skipped: ${why}. One turn draws at most ${MAX_STROKES_PER_TURN} strokes ` +
        `and ${MAX_STROKE_POINTS} move points in one stroke; look at the new screenshot and draw the rest now.`;
      note.print = `  SKIPPED ${cmd.raw}: ${why}`;
      note.logType = 'stroke_limit';
      note.logFields = { line: cmd.raw, reason: why };
    }
    return note;
  }
}
