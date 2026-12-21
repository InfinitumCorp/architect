/**
 * What the desktop app itself is missing, for `freefall doctor`.
 * Ported from walidboulanouar/freefall src/freefall/app_status.py (MIT).
 * The app records its own permission grants in
 * ~/Library/Application Support/Freefall/readiness.json (no keys, no request
 * text). This module reads that file and words the fixes for the app.
 */
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

export const STATUS_FILE = join('Library', 'Application Support', 'Freefall', 'readiness.json');
export const SETTINGS = 'System Settings > Privacy & Security';

export function statusPath(home: string = homedir()): string {
  return join(home, STATUS_FILE);
}

/** Freefall.app in /Applications or ~/Applications, else null. */
export function installedApp(home: string = homedir()): string | null {
  const places = ['/Applications/Freefall.app', join(home, 'Applications', 'Freefall.app')];
  for (const p of places) {
    try {
      if (statSync(p).isDirectory()) return p;
    } catch {
      continue;
    }
  }
  return null;
}

export interface AppReadinessStatus {
  version: 1;
  checked_at: string;
  screen_recording: boolean;
  accessibility: boolean;
  microphone: string;
  talk_shortcut_problem?: string;
  app_path?: string;
}

/** The app's last check, or null when missing or not readable as one. */
export function readStatus(path: string): AppReadinessStatus | null {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  if (d.version !== 1) return null;
  if (
    typeof d.checked_at !== 'string' ||
    typeof d.screen_recording !== 'boolean' ||
    typeof d.accessibility !== 'boolean' ||
    typeof d.microphone !== 'string'
  ) {
    return null;
  }
  return d as unknown as AppReadinessStatus;
}

/** "just now", "5 min ago", "3 h ago", "2 days ago" (Python's round() half-to-even). */
export function age(checkedAt: string, now: number): string {
  const then = Date.parse(checkedAt.replace('Z', '+00:00'));
  if (Number.isNaN(then)) return 'at an unknown time';
  const s = Math.max(0, Math.floor(now - then / 1000));
  if (s < 90) return 'just now';
  if (s < 90 * 60) return `${pyRound(s / 60)} min ago`;
  if (s < 36 * 3600) return `${pyRound(s / 3600)} h ago`;
  return `${pyRound(s / 86400)} days ago`;
}

function pyRound(v: number): number {
  const f = Math.floor(v);
  const diff = v - f;
  if (diff > 0.5) return f + 1;
  if (diff < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

export const MIC_WORDS: Record<string, string> = {
  allowed: 'ok',
  'not-asked': 'not asked yet (asked when you first hold the talk key)',
  denied: 'DENIED',
  restricted: 'restricted',
};

/** [lines to print, fixes] for the desktop app's own permissions. */
export function report(status: AppReadinessStatus | null, app: string | null, now: number = Date.now() / 1000): [string[], string[]] {
  if (status === null) {
    if (app === null) return [['Freefall.app: not found in /Applications or ~/Applications (CLI only).'], []];
    return [[`Freefall.app at ${app}: no check recorded yet.`], [
      'Open Freefall.app once (open -a Freefall) so it records its own permissions, then run freefall doctor again. ' +
        'The permissions listed at the top belong to this terminal, not to Freefall.app.',
    ]];
  }
  const where = status.app_path || (app ?? 'Freefall.app');
  const lines = [`Freefall.app's own permissions (recorded by the app ${age(status.checked_at, now)}, ${where}):`];
  const row = (label: string, value: string): string => `  ${label.padEnd(17)} ${value}`;
  lines.push(row('Screen Recording', status.screen_recording ? 'ok' : 'MISSING'));
  lines.push(row('Accessibility', status.accessibility ? 'ok' : 'MISSING'));
  lines.push(row('Microphone', MIC_WORDS[status.microphone] ?? status.microphone));
  const talk = status.talk_shortcut_problem;
  lines.push(row('Talk shortcut', !talk ? 'ok' : `NOT WORKING: ${String(talk)}`));

  const fixes: string[] = [];
  const tail = 'turn on Freefall (not this terminal), then quit and reopen Freefall.';
  if (!status.screen_recording) {
    fixes.push(
      'Freefall.app cannot see the screen: Screen Recording is off for Freefall. Open ' +
        `${SETTINGS} > Screen & System Audio Recording, ${tail}`,
    );
  }
  if (!status.accessibility) {
    fixes.push(
      'Freefall.app cannot read or use other apps, so no screen is sent and nothing is clicked or typed: ' +
        `Accessibility is off for Freefall. Open ${SETTINGS} > Accessibility (on macOS 27.3 and later: System & ` +
        `App Protection Override), ${tail} Already on? Remove Freefall with - and add this copy with +.`,
    );
  }
  if (status.microphone === 'denied') {
    fixes.push(
      `Freefall.app cannot hear you: the microphone is off for Freefall. Open ${SETTINGS} > Microphone and ` +
        'turn on Freefall, or type your request instead.',
    );
  }
  if (talk) {
    fixes.push(`Freefall.app's talk shortcut does not work: ${talk} Pick another in Freefall > Settings > Shortcuts.`);
  }
  return [lines, fixes];
}

/** [lines, fixes, the app is installed or has recorded a check]. */
export function check(home: string = homedir(), now: number = Date.now() / 1000): [string[], string[], boolean] {
  const app = installedApp(home);
  const status = readStatus(statusPath(home));
  const [lines, fixes] = report(status, app, now);
  return [lines, fixes, app !== null || status !== null];
}
