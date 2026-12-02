import { mkdir, mkdtemp, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseTsc, problemsContext, runDiagnostics, type DiagnosticsResult } from "../src/diagnostics.js";
import { expandMentions, MENTION_MARK } from "../src/mentions.js";

describe("tsc output", () => {
  it("parses errors with continuation lines and normalises paths", () => {
    const out = [
      "src\\a.ts(1,7): error TS2322: Type 'string' is not assignable to type 'number'.",
      "./src/b.ts(10,2): error TS2345: Argument of type 'X' is not assignable to parameter of type 'Y'.",
      "  Property 'id' is missing in type 'X'.",
      "random line",
    ].join("\r\n");
    expect(parseTsc(out)).toEqual([
      { path: "src/a.ts", line: 1, column: 7, severity: "error", code: "TS2322", message: "Type 'string' is not assignable to type 'number'." },
      { path: "src/b.ts", line: 10, column: 2, severity: "error", code: "TS2345", message: "Argument of type 'X' is not assignable to parameter of type 'Y'.\nProperty 'id' is missing in type 'X'." },
    ]);
  });

  it("formats context for @problems", () => {
    expect(problemsContext({ tool: null, diagnostics: [], truncated: false, timedOut: false, ms: 0 })).toMatch(/no type checker/);
    expect(problemsContext({ tool: "tsc", diagnostics: [], truncated: false, timedOut: false, ms: 1 })).toBe("@problems: tsc reports no problems.");
    const r: DiagnosticsResult = { tool: "tsc", diagnostics: [{ path: "a.ts", line: 2, column: 3, severity: "error", code: "TS1", message: "bad" }], truncated: false, timedOut: false, ms: 1 };
    expect(problemsContext(r, "@lint")).toBe("@lint (tsc --noEmit, 1 problems):\na.ts:2:3 error TS1: bad");
  });
});

describe("project type check", () => {
  let dir: string;
  let linked = true;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "diag-"));
    await mkdir(path.join(dir, "node_modules"), { recursive: true });
    try {
      await symlink(path.resolve("node_modules/typescript"), path.join(dir, "node_modules", "typescript"), "junction");
    } catch {
      linked = false;
    }
    await writeFile(path.join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, include: ["src"] }));
    await mkdir(path.join(dir, "src"));
    await writeFile(path.join(dir, "src", "a.ts"), 'export const x: number = "s";\n');
    await writeFile(path.join(dir, "src", "secret.ts"), "export const y: string = 1;\n");
    await writeFile(path.join(dir, ".architectignore"), "src/secret.ts\n");
  });
  afterAll(async () => {
    // Remove the junction itself first so the recursive delete can never reach the real package.
    if (linked) await unlink(path.join(dir, "node_modules", "typescript")).catch(() => rm(path.join(dir, "node_modules", "typescript")));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("says when there is no checker", async () => {
    const empty = await mkdtemp(path.join(tmpdir(), "diag0-"));
    expect(await runDiagnostics(empty)).toMatchObject({ tool: null, diagnostics: [] });
    await rm(empty, { recursive: true, force: true });
  });

  it("runs the project's own tsc and leaves ignored files out", async () => {
    if (!linked) return;
    const r = await runDiagnostics(dir);
    expect(r.tool).toBe("tsc");
    expect(r.diagnostics.map((d) => `${d.path}:${d.line} ${d.code}`)).toEqual(["src/a.ts:1 TS2322"]);
  }, 120_000);

  it("@problems brings the errors into a message", async () => {
    const fake = async (): Promise<DiagnosticsResult> => ({ tool: "tsc", diagnostics: [{ path: "src/a.ts", line: 1, column: 14, severity: "error", code: "TS2322", message: "nope" }], truncated: false, timedOut: false, ms: 1 });
    const goal = await expandMentions("fix @problems", dir, { diagnostics: fake });
    expect(goal.split(MENTION_MARK)[1]).toContain("src/a.ts:1:14 error TS2322: nope");
    // A real folder called "lint" keeps its meaning.
    await mkdir(path.join(dir, "lint"));
    let ran = false;
    await expandMentions("see @lint", dir, { diagnostics: async () => { ran = true; return fake(); } });
    expect(ran).toBe(false);
  });
});
