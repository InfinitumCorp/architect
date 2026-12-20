/**
 * Safety gate: allow / confirm / deny every command before it runs.
 * Ported from walidboulanouar/freefall src/freefall/safety/gate.py (MIT).
 *
 * Order of checks (same as upstream):
 *  1. Hard deny: dangerous shell text typed or pressed (rm -rf, sudo, mkfs, dd if=,
 *     fork bomb, diskutil erase, csrutil disable, a network fetch piped to a shell).
 *  2. Always-confirm: delete, quit/close, send, Run/lock key combos, typed text with a
 *     line break (it presses Return mid-text).
 *  3. Risk read of the target element's name and of the typed text (offline reader).
 *  4. Name floor: an element whose own name is risky asks, unless it backs out in a risky dialog.
 *  `confirmations=false` turns every `confirm` into `allow` except quit/close; deny always applies.
 *
 * Differences from upstream: the Python gate also runs a remote decider with a timeout
 * and a large set of Windows PowerShell/cmd deny patterns built on possessive quantifiers
 * and atomic groups that JavaScript regexes do not have. Those are not ported; the
 * decider is an injectable async function and the shell deny set covers POSIX shells.
 */
import { Command, commandElement, describeCommand, elementDialog, elementNames, MUTATING } from './commands.js';
import { BACKS_OUT, risky, readings } from './risk.js';

export type Verdict = 'allow' | 'confirm' | 'deny';
export interface Decision {
  verdict: Verdict;
  reason: string;
}
export type Platform = 'macos' | 'windows' | 'linux';

const SHELL = '(?:(?:ba|z|da|k|a|c|tc|mk|ya)?sh|fish)\\b';
const FETCH = '\\b(?:curl|wget)\\b';
const INTERP = '(?:python[0-9.]*|perl[0-9.]*|ruby|node(?:js)?|php[0-9.]*|osascript)\\b';
/** A network fetch whose output reaches a shell or an interpreter reading stdin. */
const REMOTE_SCRIPT = new RegExp(
  `${FETCH}[^\\r\\n]*?\\|&?\\s*(?:[({]\\s*)*(?:[^\\s|;&()<>\`]*/)?(?:(?:env|command|exec|nohup|xargs|sudo|doas)\\b[^|;&()\\r\\n]*?\\s)?(?:[^\\s|;&()<>\`]*/)?(?:${SHELL}|["']?\\$\\{?SHELL\\b|${INTERP}(?:\\s+-)?(?=\\s*(?:$|[;&)#\\r\\n])))` +
    `|(?:\\b${SHELL}|\\beval\\b|\\bsource\\b)[^;&|\\r\\n]*?(?:\\$\\(|<\\(|\`)[^)\`]*?${FETCH}`,
  'im',
);
export const DENY_TEXT = new RegExp(
  '(rm\\s+-[a-z]*r[a-z]*f|rm\\s+-[a-z]*f[a-z]*r|\\bsudo\\b|\\bmkfs\\b|\\bdd\\s+if=|:\\(\\)\\s*\\{|' +
    REMOTE_SCRIPT.source +
    '|\\bdiskutil\\s+erase|csrutil\\s+disable)',
  'im',
);

const sameSet = (keys: Iterable<string>, combo: readonly string[]) => {
  const k = new Set(keys);
  return combo.length === k.size && combo.every((c) => k.has(c));
};
const containsAll = (keys: Iterable<string>, combo: readonly string[]) => {
  const k = new Set(keys);
  return combo.every((c) => k.has(c));
};

export const CONFIRM_COMBOS = [['cmd', 'delete'], ['cmd', 'shift', 'delete'], ['cmd', 'option', 'delete']];
export const SEND_COMBOS = [['cmd', 'return'], ['cmd', 'shift', 'd']];
export const WINDOWS_SEND_COMBOS = [['control', 'return'], ['option', 's']];
export const WINDOWS_CONFIRM_COMBOS = [['shift', 'forwarddelete']];
export const WINDOWS_SYSTEM_COMBOS = [['cmd', 'r'], ['cmd', 'l']];
export const CLOSE_COMBOS = [['cmd', 'q'], ['cmd', 'w']];
export const WINDOWS_CLOSE_COMBOS = [['option', 'f4'], ['control', 'f4'], ['control', 'w'], ['control', 'q']];
export const CLOSE_REASON = 'quits or closes';
export const SYSTEM_REASON = 'opens Run or locks the PC';

/** Hard-deny text check, on every reading: raw, NFKC-folded, line continuations joined. */
export function deniedText(text: string): boolean {
  const joined = text.replace(/\\[\n\r]/g, '');
  const forms = new Set<string>([text, joined, ...readings(text), ...readings(joined)]);
  for (const f of forms) if (DENY_TEXT.test(f)) return true;
  return false;
}

export interface GateOptions {
  confirmations?: boolean;
  platform?: Platform;
  /** Optional async risk score for a mutating command (0..1); failure/timeout falls back to the offline reader. */
  decider?: (cmd: Command) => Promise<number>;
  deciderTimeoutMs?: number;
  riskThreshold?: number;
}

function closeCombos(p: Platform) {
  return p === 'macos' ? CLOSE_COMBOS : WINDOWS_CLOSE_COMBOS;
}

export class Gate {
  readonly confirmations: boolean;
  readonly platform: Platform;
  constructor(private readonly opts: GateOptions = {}) {
    this.confirmations = opts.confirmations !== false;
    this.platform = opts.platform ?? 'macos';
  }

  /** Verdict for one command. `targets` are table elements the command lands on (besides its own). */
  async check(cmd: Command, targets: Array<Record<string, unknown>> = []): Promise<Decision> {
    const hard = this.hard(cmd);
    if (hard) return hard;
    const soft = this.always(cmd);
    if (soft) return this.confirmations || soft.reason === CLOSE_REASON ? soft : { verdict: 'allow', reason: 'confirmations off' };
    if (!MUTATING.has(cmd.verb)) return { verdict: 'allow', reason: 'not mutating' };
    const floor = this.nameFloor(cmd, targets);
    if (floor) return this.confirmations ? floor : { verdict: 'allow', reason: 'confirmations off' };
    const score = await this.score(cmd);
    if (score >= (this.opts.riskThreshold ?? 0.5)) {
      return this.confirmations
        ? { verdict: 'confirm', reason: `risky: ${describeCommand(cmd)}` }
        : { verdict: 'allow', reason: 'confirmations off' };
    }
    return { verdict: 'allow', reason: 'low risk' };
  }

  private hard(cmd: Command): Decision | null {
    const text = cmd.verb === 'type' || cmd.verb === 'el_type' ? String(cmd.args.text ?? '') : '';
    if (text && deniedText(text)) return { verdict: 'deny', reason: 'dangerous shell text' };
    return null;
  }

  private always(cmd: Command): Decision | null {
    if (cmd.verb === 'press') {
      const keys: string[] = cmd.args.keys;
      if (closeCombos(this.platform).some((c) => containsAll(keys, c))) return { verdict: 'confirm', reason: CLOSE_REASON };
      const confirm = this.platform === 'macos' ? CONFIRM_COMBOS : WINDOWS_CONFIRM_COMBOS;
      if (confirm.some((c) => sameSet(keys, c))) return { verdict: 'confirm', reason: 'deletes files' };
      const send = this.platform === 'macos' ? SEND_COMBOS : WINDOWS_SEND_COMBOS;
      if (send.some((c) => sameSet(keys, c))) return { verdict: 'confirm', reason: 'sends' };
      if (this.platform !== 'macos' && WINDOWS_SYSTEM_COMBOS.some((c) => sameSet(keys, c))) {
        return { verdict: 'confirm', reason: SYSTEM_REASON };
      }
    }
    if ((cmd.verb === 'type' || cmd.verb === 'el_type') && /[\r\n]/.test(String(cmd.args.text ?? ''))) {
      return { verdict: 'confirm', reason: 'typed text with a line break presses Return' };
    }
    return null;
  }

  /** An element whose own name is risky asks even on a low score; a Cancel in a risky dialog does not. */
  private nameFloor(cmd: Command, targets: Array<Record<string, unknown>>): Decision | null {
    const els = [commandElement(cmd), ...targets].filter((e): e is Record<string, unknown> => !!e);
    for (const el of els) {
      const names = elementNames(el);
      if (names.some((n) => risky(n)) && !names.every((n) => BACKS_OUT.test(n.trim()))) {
        return { verdict: 'confirm', reason: `target named ${JSON.stringify(names[0])} is risky` };
      }
      const dialog = elementDialog(el);
      if (dialog && risky(dialog) && !names.some((n) => BACKS_OUT.test(n.trim()))) {
        return { verdict: 'confirm', reason: 'button in a risky dialog' };
      }
    }
    return null;
  }

  private async score(cmd: Command): Promise<number> {
    const text = `${cmd.verb === 'type' || cmd.verb === 'el_type' ? cmd.args.text ?? '' : ''} ${cmd.verb === 'open' ? cmd.args.text ?? '' : ''}`;
    const offline = () => (risky(text) ? 1 : 0);
    if (!this.opts.decider) return offline();
    try {
      const timeout = new Promise<number>((_, rej) => setTimeout(() => rej(new Error('decider timeout')), this.opts.deciderTimeoutMs ?? 4000));
      const s = await Promise.race([this.opts.decider(cmd), timeout]);
      return Number.isFinite(s) ? Math.max(s, offline()) : offline();
    } catch {
      return offline();
    }
  }
}
