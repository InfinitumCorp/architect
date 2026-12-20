/**
 * One agent acts on this computer at a time.
 * Ported from walidboulanouar/freefall src/freefall/safety/acting.py (MIT).
 *
 * Python uses flock/msvcrt on a fixed per-user file. Node has no flock, so the
 * lock is an exclusive-create file holding the owner's pid; a lock whose pid is
 * no longer alive is stale and is taken over, so a crashed run lets go.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const LOCK_FILE_NAME = 'acting.lock';
export const ACTING_MESSAGE =
  'Another Freefall agent is acting on this computer. Stop it first (Esc twice, or Stop in the app), then try again.';

export class AgentActing extends Error {
  constructor(message: string = ACTING_MESSAGE) {
    super(message);
    this.name = 'AgentActing';
  }
}

export class LockUnavailable extends AgentActing {
  constructor(cause: NodeJS.ErrnoException) {
    super(
      `Freefall cannot create its acting lock (${cause.code ?? cause.message}), so it will not act. ` +
        'Check that your home folder is writable, then try again.',
    );
    this.name = 'LockUnavailable';
  }
}

/** Fixed per user; `home` is injectable for tests. */
export function lockPath(home: string = os.homedir()): string {
  return path.join(home, '.freefall', LOCK_FILE_NAME);
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export interface ActingLock {
  release(): void;
}

/** Take the lock now; AgentActing if another live run holds it. */
export function acquireActing(home?: string): ActingLock {
  const file = lockPath(home);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  } catch (e) {
    throw new LockUnavailable(e as NodeJS.ErrnoException);
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(file, 'wx', 0o600);
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      let released = false;
      return {
        release() {
          if (released) return;
          released = true;
          try {
            if (fs.readFileSync(file, 'utf8').trim() === String(process.pid)) fs.unlinkSync(file);
          } catch {
            /* already gone */
          }
        },
      };
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      if (err.code !== 'EEXIST') throw new LockUnavailable(err);
      let owner = NaN;
      try {
        owner = parseInt(fs.readFileSync(file, 'utf8').trim(), 10);
      } catch {
        /* unreadable: treat as stale */
      }
      // Another session in this same process also excludes (like two sessions in one brain).
      if (pidAlive(owner)) throw new AgentActing();
      try {
        fs.unlinkSync(file);
      } catch {
        /* lost the race: loop and retry */
      }
    }
  }
  throw new AgentActing();
}

/** Run `fn` holding the acting lock. */
export async function acting<T>(fn: () => Promise<T> | T, home?: string): Promise<T> {
  const lock = acquireActing(home);
  try {
    return await fn();
  } finally {
    lock.release();
  }
}
