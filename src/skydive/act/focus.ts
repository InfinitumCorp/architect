/**
 * Bring the target app back to the front before keyboard input. Ported from
 * walidboulanouar/freefall src/freefall/act/focus.py (MIT; see third_party/freefall/).
 *
 * The brain records the app in front when a prompt opens and, before the next
 * keyboard line, activates it again and checks it is frontmost
 * (bringToFront); if it cannot, the line is refused and nothing is typed.
 * macOS only: the frontmost app is read from LaunchServices (`lsappinfo`).
 * Other platforms have no reader (makeFrontApp returns null).
 */
import { spawnSync } from 'node:child_process';

export const LSAPPINFO = '/usr/bin/lsappinfo';
export const OPEN = '/usr/bin/open';
export const REFOCUS_TIMEOUT_S = 1.0;
export const REFOCUS_POLL_S = 0.05;
const PID_RE = /"pid"\s*=\s*(\d+)/;
const BUNDLE_RE = /"CFBundleIdentifier"\s*=\s*"([A-Za-z0-9][A-Za-z0-9.\-]*)"/;
const NAME_RE = /"LSDisplayName"\s*=\s*"(.*)"\s*$/m;

export interface FrontApp {
  frontPid(): number | null | Promise<number | null>;
  activate(pid: number): boolean | Promise<boolean>;
  openApp(pid: number): boolean | Promise<boolean>;
  bundleId(pid: number): string | null | Promise<string | null>;
  appName(pid: number): string | null | Promise<string | null>;
}

export function parsePid(text: string): number | null {
  const m = PID_RE.exec(text);
  return m ? Number(m[1]) : null;
}
export function parseBundleId(text: string): string | null {
  const m = BUNDLE_RE.exec(text);
  return m ? m[1] : null;
}
/** Display name for a prompt: control characters dropped, at most 60 characters. */
export function parseAppName(text: string): string | null {
  const m = NAME_RE.exec(text);
  if (!m) return null;
  // eslint-disable-next-line no-control-regex
  const name = [...m[1]].filter((ch) => !/[\u0000-\u001f\u007f-\u009f]/.test(ch)).join('').slice(0, 60).trim();
  return name || null;
}

export class MacFrontApp implements FrontApp {
  constructor(private readonly lsappinfo: string = LSAPPINFO, private readonly open: string = OPEN) {}

  private run(bin: string, args: string[], timeoutMs: number): { out: string; code: number | null } {
    const r = spawnSync(bin, args, { encoding: 'utf8', timeout: timeoutMs });
    if (r.error) throw r.error;
    return { out: (r.stdout ?? '').trim(), code: r.status };
  }
  private ls(...args: string[]): string {
    return this.run(this.lsappinfo, args, 2000).out;
  }
  frontPid(): number | null {
    try {
      const asn = this.ls('front');
      if (!asn) return null;
      return parsePid(this.ls('info', '-only', 'pid', asn));
    } catch { return null; }
  }
  /** Activation through AppKit is not available from Node; `open -b` is the fallback path. */
  activate(_pid: number): boolean { return false; }
  bundleId(pid: number): string | null {
    try { return parseBundleId(this.ls('info', '-only', 'bundleid', `#${pid}`)); } catch { return null; }
  }
  appName(pid: number): string | null {
    try { return parseAppName(this.ls('info', '-only', 'name', `#${pid}`)); } catch { return null; }
  }
  /** `open -b <bundle id>`: fixed argv, no shell. */
  openApp(pid: number): boolean {
    const bundle = this.bundleId(pid);
    if (bundle === null) return false;
    try { return this.run(this.open, ['-b', bundle], 5000).code === 0; } catch { return false; }
  }
}

const realSleep = (s: number): Promise<void> => new Promise((r) => setTimeout(r, s * 1000));

/**
 * Bring `pid` to the front and wait until it is frontmost. Resolves how it got
 * there ('already', 'activate', 'open') only once the frontmost app has been
 * read back as `pid`; null if it never was.
 */
export async function bringToFront(
  front: FrontApp,
  pid: number,
  timeoutS: number = REFOCUS_TIMEOUT_S,
  pollS: number = REFOCUS_POLL_S,
  sleep: (s: number) => Promise<void> = realSleep,
): Promise<'already' | 'activate' | 'open' | null> {
  if ((await front.frontPid()) === pid) return 'already';
  const readBack = async (): Promise<boolean> => {
    for (let i = 0; i < Math.max(1, Math.round(timeoutS / pollS)); i++) {
      await sleep(pollS);
      if ((await front.frontPid()) === pid) return true;
    }
    return false;
  };
  if ((await front.activate(pid)) && (await readBack())) return 'activate';
  if ((await front.openApp(pid)) && (await readBack())) return 'open';
  return null;
}

export function makeFrontApp(platform: string = process.platform): FrontApp | null {
  return platform === 'darwin' ? new MacFrontApp() : null;
}
