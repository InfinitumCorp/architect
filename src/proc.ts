import { execFile, spawn, type ChildProcess, type SpawnOptions } from "node:child_process";

/**
 * Kill a process and everything it started. Killing only a shell leaves its children running and
 * holding the output pipes, so a "timed out" command would never actually finish.
 */
export function killTree(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid || child.exitCode !== null) return;
  if (process.platform === "win32") {
    execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, (err) => {
      if (err) child.kill("SIGKILL");
    });
    return;
  }
  execFile("ps", ["-A", "-o", "pid=,ppid="], { maxBuffer: 4_000_000 }, (_err, stdout) => {
    const children = new Map<number, number[]>();
    for (const line of String(stdout ?? "").split("\n")) {
      const [p, parent] = line.trim().split(/\s+/).map(Number);
      if (p && parent) children.set(parent, [...(children.get(parent) ?? []), p]);
    }
    const tree = [pid];
    for (let i = 0; i < tree.length; i++) tree.push(...(children.get(tree[i]!) ?? []));
    for (const p of tree) {
      try {
        process.kill(p, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
  });
}

export interface ShellRun {
  /** Exit code; 1 when the command could not start or was killed. */
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** How much of each stream is kept: the start and the end, which is where the errors are. */
const MAX_OUTPUT = 2_000_000;
const clip = (s: string) => (s.length > MAX_OUTPUT * 2 ? `${s.slice(0, MAX_OUTPUT)}\n…\n${s.slice(-MAX_OUTPUT)}` : s);

/** Run one command line through the shell, with a time limit that is always honoured. */
export function runCommandLine(command: string, opts: SpawnOptions & { timeoutMs: number }): Promise<ShellRun> {
  const { timeoutMs, ...spawnOpts } = opts;
  return new Promise((resolve) => {
    const child = spawn(command, { ...spawnOpts, shell: true, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let grace: NodeJS.Timeout | undefined;
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      resolve({ code: timedOut && code === 0 ? 1 : code, stdout: clip(stdout), stderr: clip(stderr), timedOut });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      // A process that detached itself can still hold the pipes: stop waiting for it.
      grace = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish(1);
      }, 3_000);
    }, timeoutMs);
    child.stdin?.on("error", () => {});
    child.stdin?.end();
    child.stdout?.setEncoding("utf8").on("data", (d: string) => {
      stdout += d;
      if (stdout.length > MAX_OUTPUT * 3) stdout = clip(stdout);
    });
    child.stderr?.setEncoding("utf8").on("data", (d: string) => {
      stderr += d;
      if (stderr.length > MAX_OUTPUT * 3) stderr = clip(stderr);
    });
    child.on("close", (code) => finish(code ?? 1));
    child.on("error", (err) => {
      stderr += String(err);
      finish(1);
    });
  });
}
