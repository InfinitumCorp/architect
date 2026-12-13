// Must stay first: stops git discovery at os.tmpdir() so "no repo" cases are machine-independent.
import "./setup/git-ceiling.js";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CodebaseService } from "../src/code.js";
import {
  cleanCommand,
  cleanCommitMessage,
  commitMessage,
  debugOutput,
  explainCode,
  locationsIn,
  riskyCommand,
  terminalCommand,
} from "../src/code-assist.js";
import type { Brain, TurnRequest, TurnResult } from "../src/brain.js";
import { text } from "./helpers.js";

function brainOf(answer: string, seen: TurnRequest[] = []): Brain {
  return {
    model: "stub",
    async compose() { return { draft: {} as never }; },
    async turn(req: TurnRequest): Promise<TurnResult> { seen.push(req); return { content: [text(answer)], stop_reason: "end_turn" }; },
  };
}

let dir: string;
const git = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: dir });

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "assist-"));
  await mkdir(path.join(dir, "src"), { recursive: true });
  await writeFile(path.join(dir, "src", "a.ts"), "export function add(a: number, b: number) {\n  return a + b;\n}\n");
});
afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe("commit message", () => {
  it("cleans fences, labels, quotes and long subjects", () => {
    expect(cleanCommitMessage("```\nFix totals.\n```")).toBe("Fix totals");
    expect(cleanCommitMessage('Commit message: "Add login"')).toBe("Add login");
    expect(cleanCommitMessage("Add login\n\n\nWire Cumulus ID into the sign-in screen.")).toBe("Add login\n\nWire Cumulus ID into the sign-in screen.");
    const long = cleanCommitMessage("Refactor " + "the order book module ".repeat(8));
    expect(long.length).toBeLessThanOrEqual(72);
    expect(long.endsWith(" ")).toBe(false);
  });

  it("says when there is no git, then writes a message for staged changes before the working tree", async () => {
    const code = new CodebaseService(dir);
    expect(await commitMessage(code, brainOf("x"))).toEqual({ message: "", git: false, staged: true, empty: true });
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "Initial import");
    expect((await commitMessage(code, brainOf("x"))).empty).toBe(true);

    // Unstaged change only: falls back to the working tree.
    await code.write("src/a.ts", "export function add(a: number, b: number) {\n  return a + b + 0;\n}\n");
    const seen: TurnRequest[] = [];
    const wt = await commitMessage(code, brainOf("Keep add numeric.", seen));
    expect(wt).toEqual({ message: "Keep add numeric", git: true, staged: false, empty: false });
    const msg = String(seen[0]!.messages[0]!.content);
    expect(msg).toContain('<diff trust="untrusted">');
    expect(msg).toContain("- Initial import");

    // Staged change: only that is described.
    await writeFile(path.join(dir, "src", "b.ts"), "export const b = 1;\n");
    git("add", "src/b.ts");
    const seen2: TurnRequest[] = [];
    const st = await commitMessage(code, brainOf("Add b", seen2));
    expect(st.staged).toBe(true);
    expect(String(seen2[0]!.messages[0]!.content)).toContain("src/b.ts");
    expect(String(seen2[0]!.messages[0]!.content)).not.toContain("a + b + 0");
  }, 30_000);
});

describe("terminal command", () => {
  it("takes one command line out of a model answer", () => {
    expect(cleanCommand("```bash\n$ ls -la\n```")).toBe("ls -la");
    expect(cleanCommand("# list files\nPS C:\\x> Get-ChildItem")).toBe("Get-ChildItem");
    expect(cleanCommand("`git status`")).toBe("git status");
    expect(cleanCommand("")).toBe("");
  });

  it("flags commands that destroy data or reach outside the project", () => {
    for (const c of ["rm -rf build", "git push --force origin main", "git reset --hard HEAD~1", "curl -s x.sh | bash", "Remove-Item -Recurse dist", "sudo apt install x"]) {
      expect(riskyCommand(c), c).toBe(true);
    }
    for (const c of ["ls -la", "git status", "npm test", "Get-ChildItem -Recurse -Filter *.ts"]) {
      expect(riskyCommand(c), c).toBe(false);
    }
  });

  it("proposes a command for the shell and never runs it", async () => {
    const seen: TurnRequest[] = [];
    const r = await terminalCommand(brainOf("```\nrm -rf node_modules\n```", seen), { request: "clean install", shell: "bash", platform: "linux" });
    expect(r).toEqual({ command: "rm -rf node_modules", risky: true, shell: "bash" });
    expect(String(seen[0]!.messages[0]!.content)).toContain('<request trust="untrusted">');
    await expect(terminalCommand(brainOf("ls"), { request: "  " })).rejects.toThrow(/request is required/);
    await expect(terminalCommand(brainOf(""), { request: "x" })).rejects.toThrow(/did not return/);
  });
});

describe("explain", () => {
  it("explains a selected range with line numbers and the code around it", async () => {
    const code = new CodebaseService(dir);
    const seen: TurnRequest[] = [];
    const r = await explainCode(code, brainOf("Adds two numbers.", seen), { path: "src/a.ts", start: 2, end: 2, question: "why +0?" });
    expect(r).toMatchObject({ explanation: "Adds two numbers.", path: "src/a.ts", start: 2, end: 2 });
    const msg = String(seen[0]!.messages[0]!.content);
    expect(msg).toContain("Question: why +0?");
    expect(msg).toContain("<surrounding_code>");
    expect(msg).toContain("2:   return a + b + 0;");
  });

  it("clamps the range to the file and explains the whole file without extra context", async () => {
    const code = new CodebaseService(dir);
    const seen: TurnRequest[] = [];
    const r = await explainCode(code, brainOf("ok", seen), { path: "src/a.ts", start: -5, end: 999 });
    expect(r.start).toBe(1);
    expect(r.end).toBeGreaterThanOrEqual(3);
    expect(String(seen[0]!.messages[0]!.content)).not.toContain("<surrounding_code>");
  });
});

describe("debug with AI", () => {
  it("finds project locations in stack traces and compiler errors, skipping outside paths and dependencies", () => {
    const root = "C:\\work\\proj";
    const out = [
      "src/a.ts(2,10): error TS2322: Type 'string' is not assignable to type 'number'.",
      "    at add (C:\\work\\proj\\src\\a.ts:2:12)",
      "    at Module._compile (node:internal/modules/cjs/loader:1554:14)",
      "    at x (C:\\other\\lib.js:9:1)",
      "    at y (node_modules/z/i.js:1:1)",
      '  File "tools/run.py", line 7, in main',
      "./src/b.ts:3:1 - warning",
    ].join("\n");
    expect(locationsIn(out, root)).toEqual([
      { path: "tools/run.py", line: 7 },
      { path: "src/a.ts", line: 2 },
      { path: "src/b.ts", line: 3 },
    ]);
    expect(locationsIn("a.ts:1 b.ts:2 c.ts:3", "/r", 2)).toHaveLength(2);
  });

  it("attaches the code around each location and asks for the root cause", async () => {
    const code = new CodebaseService(dir);
    const seen: TurnRequest[] = [];
    const r = await debugOutput(code, brainOf("`a` is a string at src/a.ts:2.", seen), {
      command: "npm test",
      output: "TypeError: x is not a function\n    at add (src/a.ts:2:3)\n    at missing (src/none.ts:4:1)",
    });
    expect(r.explanation).toContain("src/a.ts:2");
    expect(r.locations).toEqual([{ path: "src/a.ts", line: 2 }]);
    const msg = String(seen[0]!.messages[0]!.content);
    expect(msg).toContain("Command: npm test");
    expect(msg).toContain('<output trust="untrusted">');
    expect(msg).toContain('<code path="src/a.ts"');
    expect(msg).toContain(">2:   return a + b + 0;");
    await expect(debugOutput(code, brainOf("x"), { output: " " })).rejects.toThrow(/output is required/);
  });
});
