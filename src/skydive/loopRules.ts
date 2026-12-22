/**
 * Pure rules of the planner loop. Ported from walidboulanouar/freefall
 * src/freefall/brain/loop.py (MIT; see third_party/freefall/): which lines move
 * keyboard focus, which keep the app, which send keys, the per-platform
 * system-wide shortcut tables used by Background and Private Drive, app-name
 * matching, and the per-action timing table.
 */
import type { Command } from './commands.js';
import { pad, truncate } from './console.js';
import type { ActionTiming } from './clock.js';
import { resolvePlatform } from './platforms.js';

export const MODIFIER_KEYS: ReadonlySet<string> = new Set(['cmd', 'control', 'option', 'shift', 'fn']);
export const CHORD_MODIFIERS: ReadonlySet<string> = new Set(['cmd', 'control', 'option']);
/** Roles that keep keyboard focus once clicked or pressed. */
export const TEXT_ROLES: ReadonlySet<string> = new Set([
  'AXTextField', 'AXTextArea', 'AXSearchField', 'AXComboBox', 'field', 'combobox',
]);
export const LET_GO_TIMEOUT_S = 3.0;
export const ANSWER_GRACE_S = 0.1;
export const ANSWER_KEY = 'user key_down';
export const STOPPED_BEFORE_SEND = 'stopped_before_send';
export const TARGET_NOT_IN_FRONT = 'target app is not in front; nothing was typed';
export const RETARGET_WAIT_S = 0.5;
export const RETARGET_POLL_S = 0.05;
/** Apps a pending click is never typed into, without asking (lower case). */
export const ADOPT_NEVER: ReadonlySet<string> = new Set([
  'com.apple.securityagent',
  'com.apple.coreservicesuiagent',
  'com.apple.coreservices.uiagent',
  'com.apple.usernotificationcenter',
  'com.apple.localauthentication.uiagent',
]);
export const BACKGROUND_OPENED =
  '{line} ran. In Background mode the app opens but stays behind the window in front, so the screenshot ' +
  'may still show another app in front: that is expected. Keys and typing now go to it. Do not open it ' +
  'again to bring it forward; carry on with the task, or write done if opening it was the task.';

export const DEICTIC = /\b(this|that|these|those|here|there|it)\b/i;

const subset = (a: Iterable<string>, b: ReadonlySet<string>): boolean => [...a].every((k) => b.has(k));

/** A line after which keyboard focus may be elsewhere. */
export function movesFocus(cmd: Command): boolean {
  const v = cmd.verb;
  const a = cmd.args;
  if (['el_focus', 'el_type', 'el_press', 'click', 'double', 'drag', 'open', 'type'].includes(v)) return true;
  if (v === 'hold' || v === 'release') return a.key === 'all' || !MODIFIER_KEYS.has(a.key);
  return v === 'press' && !subset(a.keys as string[], MODIFIER_KEYS);
}

/** A planned line after which keys surely still go to the same app. */
export function keepsApp(
  cmd: Command,
  hit: Record<string, any> | null,
  focus: Record<string, any> | null,
  held: ReadonlySet<string>,
  clicksKeepApp = false,
): boolean {
  const v = cmd.verb;
  const a = cmd.args;
  const isObj = (x: unknown): x is Record<string, any> => typeof x === 'object' && x !== null && !Array.isArray(x);
  if ([...held].some((k) => CHORD_MODIFIERS.has(k))) return false;
  if (v === 'move' || v === 'scroll') return !('x' in a) || isObj(hit);
  if (['wait', 'say', 'note', 'point', 'inspect', 'type'].includes(v)) return true;
  if (['click', 'double', 'el_focus', 'el_type', 'el_press'].includes(v)) {
    const el = v.startsWith('el_') ? a.element : hit;
    return clicksKeepApp && isObj(el) && TEXT_ROLES.has(el.role);
  }
  if (v === 'press') {
    return !(a.keys as string[]).some((k) => CHORD_MODIFIERS.has(k)) && isObj(focus) && TEXT_ROLES.has(focus.role);
  }
  return false;
}

/** A line whose input goes to the app with keyboard focus (a release is left out). */
export function sendsKeys(cmd: Command): boolean {
  if (['type', 'press', 'el_type', 'el_press'].includes(cmd.verb)) return true;
  return cmd.verb === 'hold' && cmd.args.key !== 'mouse';
}

type Combo = ReadonlySet<string>;
const C = (...k: string[]): Combo => new Set(k);

export const SESSION_COMBOS_MACOS: Combo[] = [
  C('control', 'cmd', 'q'), C('cmd', 'shift', 'q'), C('cmd', 'option', 'shift', 'q'),
  C('cmd', 'option', 'escape'), C('cmd', 'option', 'shift', 'escape'),
];
export const SYSTEM_COMBOS_MACOS: Combo[] = [
  C('cmd', 'option', 'd'), C('cmd', 'f5'), C('cmd', 'option', 'f5'),
  C('control', 'f2'), C('control', 'f3'), C('control', 'f8'),
];
export const GLOBAL_COMBOS: Record<string, Combo[]> = {
  macos: [
    C('cmd', 'space'), C('cmd', 'option', 'space'), C('cmd', 'tab'), C('cmd', 'shift', 'tab'),
    ...SESSION_COMBOS_MACOS, ...SYSTEM_COMBOS_MACOS,
  ],
  windows: [
    C('cmd'), C('cmd', 's'), C('cmd', 'r'), C('cmd', 'tab'), C('control', 'escape'),
    C('option', 'tab'), C('option', 'shift', 'tab'),
  ],
  linux: [C('cmd'), C('cmd', 'space'), C('cmd', 'tab'), C('option', 'tab'), C('option', 'shift', 'tab'), C('option', 'f2')],
};
export const SCREENSHOT_COMBOS: Combo[] = ['3', '4', '5'].flatMap((k) => [C('cmd', 'shift', k), C('cmd', 'shift', k, 'control')]);

/** The keys of a chord as compared: right-hand modifiers as left, fn and globe dropped. */
export function chordKeys(keys: string[]): Set<string> {
  const out = new Set(keys.map((k) => (k.startsWith('right') && k !== 'right' ? k.slice('right'.length) : k)));
  out.delete('fn');
  out.delete('globe');
  return out;
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((k) => b.has(k));
const inCombos = (keys: ReadonlySet<string>, combos: Combo[]): boolean => combos.some((c) => sameSet(keys, c));

/** True for a `press` of a system-wide shortcut on this platform. */
export function globalShortcut(cmd: Command, platform?: string | null): boolean {
  if (cmd.verb !== 'press') return false;
  return inCombos(chordKeys(cmd.args.keys), GLOBAL_COMBOS[resolvePlatform(platform ?? null)]!);
}

/** True for a `press` Private Drive refuses: a system-wide shortcut, or on macOS a screenshot chord. */
export function privateDriveShortcut(cmd: Command, platform?: string | null): boolean {
  if (globalShortcut(cmd, platform)) return true;
  if (cmd.verb !== 'press' || resolvePlatform(platform ?? null) !== 'macos') return false;
  return inCombos(chordKeys(cmd.args.keys), SCREENSHOT_COMBOS);
}

/** Is `front` what `open "opened"` asked for? Loose: "Chrome" matches "Google Chrome"; a folder opens in Finder. */
export function sameApp(opened: string, front: string): boolean {
  const strip = (s: string): string => s.trim().toLowerCase().replace(/\.app$/, '').trim();
  const a = strip(opened);
  const b = strip(front);
  return !!(a && b) && (b.includes(a) || a.includes(b) || b === 'finder');
}

/** Per-action timing table in milliseconds, padded by terminal columns. */
export function timingTable(timings: ActionTiming[]): string {
  const cols = ['observation', 'transport', 'inference', 'line', 'dispatch', 'app_response', 'feedback', 'total'] as const;
  const short = ['obs', 'net', 'inf', 'line', 'disp', 'app', 'fb', 'total'];
  const head = pad('#', 5, '>') + '  ' + pad('command', 34) + short.map((s) => pad(s, 7, '>')).join('');
  const rows = [head, '-'.repeat(head.length)];
  for (const t of timings) {
    const c = t.clocks();
    const cells = cols.map((k) => pad(c[k] === null ? '-' : c[k]!.toFixed(0), 7, '>')).join('');
    rows.push(pad(`${t.turn}.${t.index}`, 5) + '  ' + pad(truncate(t.command, 34), 34) + cells);
  }
  return rows.join('\n');
}
