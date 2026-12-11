/**
 * Problems, like the Problems panel and Cursor's @Lint Errors: the project's current type errors from
 * its own TypeScript compiler (`node_modules/typescript`, run with `--noEmit`, so nothing is written).
 * Only the project's installed compiler is used; nothing is downloaded and no npm script is run.
 * Files in .architectignore / .cursorignore are left out.
 */
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import path from "node:path";
import { aiIgnored } from "./ignore.js";

export interface Diagnostic {
  path: string;
  line: number;
  column: number;
  severity: "error" | "warning";
  code: string;
  message: string;
}

export interface DiagnosticsResult {
  /** The checker that ran, or null when the project has none Architect can run. */
  tool: "tsc" | null;
  diagnostics: Diagnostic[];
  /** More problems than were returned. */
  truncated: boolean;
  timedOut: boolean;
  ms: number;
}

const MAX = 200;

/** Diagnostics from `tsc --pretty false` output: `file(line,col): error TS1234: message`. */
export function parseTsc(output: string): Diagnostic[] {
  const out: Diagnostic[] = [];
  let last: Diagnostic | undefined;
  for (const raw of output.replace(/\r\n/g, "\n").split("\n")) {
    const m = /^(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.*)$/.exec(raw);
    if (m) {
      last = {
        path: m[1]!.replace(/\\/g, "/").replace(/^\.\//, ""),
        line: Number(m[2]),
        column: Number(m[3]),
        severity: m[4] as "error" | "warning",
        code: m[5]!,
        message: m[6]!.trim(),
      };
      out.push(last);
    } else if (last && /^\s{2,}\S/.test(raw)) {
      // A continuation line of the previous message (tsc indents the elaboration).
      last.message += `\n${raw.trim()}`;
    }
  }
  return out;
}

const exists = (p: string) => stat(p).then(() => true, () => false);

/** The project's TypeScript compiler entry point, when it has one and a tsconfig.json. */
export async function projectTsc(root: string): Promise<string | undefined> {
  const tsc = path.join(root, "node_modules", "typescript", "bin", "tsc");
  return (await exists(path.join(root, "tsconfig.json"))) && (await exists(tsc)) ? tsc : undefined;
}

/** Run the project's type checker and return its problems, best first (errors, then by file and line). */
export async function runDiagnostics(root: string, opts: { timeoutMs?: number } = {}): Promise<DiagnosticsResult> {
  const started = Date.now();
  const tsc = await projectTsc(root);
  if (!tsc) return { tool: null, diagnostics: [], truncated: false, timedOut: false, ms: 0 };
  const { stdout, timedOut } = await new Promise<{ stdout: string; timedOut: boolean }>((resolve) => {
    execFile(
      process.execPath,
      [tsc, "--noEmit", "--pretty", "false", "-p", "tsconfig.json"],
      { cwd: root, timeout: opts.timeoutMs ?? 180_000, maxBuffer: 32_000_000, windowsHide: true },
      (err, out) => resolve({ stdout: String(out ?? ""), timedOut: Boolean(err && (err as NodeJS.ErrnoException & { killed?: boolean }).killed) }),
    );
  });
  const ignored = await aiIgnored(root);
  const all = parseTsc(stdout).filter((d) => !d.path.startsWith("../") && !path.isAbsolute(d.path) && !ignored(d.path));
  all.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1) || a.path.localeCompare(b.path) || a.line - b.line);
  return { tool: "tsc", diagnostics: all.slice(0, MAX), truncated: all.length > MAX, timedOut, ms: Date.now() - started };
}

/** The problems as message context for `@problems` / `@lint`. */
export function problemsContext(r: DiagnosticsResult, mention = "@problems"): string {
  if (!r.tool) return `${mention}: no type checker found (needs tsconfig.json and node_modules/typescript).`;
  if (r.timedOut) return `${mention}: the type checker did not finish in time.`;
  if (!r.diagnostics.length) return `${mention}: tsc reports no problems.`;
  const shown = r.diagnostics.slice(0, 50);
  const list = shown.map((d) => `${d.path}:${d.line}:${d.column} ${d.severity} ${d.code}: ${d.message}`).join("\n");
  const more = r.diagnostics.length - shown.length + (r.truncated ? 1 : 0);
  return `${mention} (tsc --noEmit, ${r.diagnostics.length}${r.truncated ? "+" : ""} problems):\n${list}${more > 0 ? `\n… and more` : ""}`;
}
