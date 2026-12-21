// Must stay first: stops git discovery at os.tmpdir() so "no repo" cases are machine-independent.
import "./setup/git-ceiling.js";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CodebaseService } from "../src/code.js";
import { cleanPrDescription, findReferences, prDescription, safeRef, testsInstruction } from "../src/code-assist.js";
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
  dir = await mkdtemp(path.join(tmpdir(), "assist-pr-"));
  await mkdir(path.join(dir, "src"), { recursive: true });
  await writeFile(path.join(dir, "src", "a.ts"), "export function add(a: number, b: number) {\n  return a + b;\n}\n");
  await writeFile(path.join(dir, "src", "b.ts"), "import { add } from \"./a\";\nexport const total = add(1, 2);\nconst addition = 3;\n");
});
afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe("PR description", () => {
  it("accepts only plain branch names", () => {
    expect(safeRef("main")).toBe(true);
    expect(safeRef("origin/feat/x-1")).toBe(true);
    expect(safeRef("--output=x")).toBe(false);
    expect(safeRef("a..b")).toBe(false);
    expect(safeRef("a b")).toBe(false);
  });

  it("reads JSON, fenced JSON and prose answers", () => {
    expect(cleanPrDescription('{"title":"Add login.","body":"## Summary\\n- x"}')).toEqual({ title: "Add login", body: "## Summary\n- x" });
    expect(cleanPrDescription('```json\n{"title":"T","body":"B"}\n```')).toEqual({ title: "T", body: "B" });
    expect(cleanPrDescription("# Fix totals\n\nBody text")).toEqual({ title: "Fix totals", body: "Body text" });
    expect(cleanPrDescription(`{"title":"${"word ".repeat(30)}","body":""}`).title.length).toBeLessThanOrEqual(72);
  });

  it("says no git, then summarises the branch against its base", async () => {
    const code = new CodebaseService(dir);
    expect((await prDescription(code, brainOf("x"))).git).toBe(false);
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("commit", "-qm", "Initial import");
    expect((await prDescription(code, brainOf("x"))).empty).toBe(true);
    git("checkout", "-qb", "feat/more");
    await writeFile(path.join(dir, "src", "a.ts"), "export function add(a: number, b: number) {\n  return a + b + 0;\n}\n");
    git("commit", "-qam", "Keep add numeric");
    const seen: TurnRequest[] = [];
    const pr = await prDescription(code, brainOf('{"title":"Keep add numeric","body":"## Summary\\n- ok"}', seen));
    expect(pr).toMatchObject({ title: "Keep add numeric", base: "main", commits: 1, empty: false, git: true });
    const sent = JSON.stringify(seen[0]!.messages);
    expect(sent).toContain("Keep add numeric");
    expect(sent).toContain("a + b + 0");
    // A hostile base name never reaches git.
    expect((await prDescription(code, brainOf("x"), { base: "--output=/tmp/x" })).empty).toBe(true);
  });
});

describe("find references", () => {
  it("lists whole-word uses, definitions first, and rejects non-identifiers", async () => {
    const code = new CodebaseService(dir);
    const r = await findReferences(code, "add");
    expect(r.references[0]).toMatchObject({ path: "src/a.ts", line: 1, kind: "definition" });
    expect(r.references.some((x) => x.path === "src/b.ts" && x.kind === "usage")).toBe(true);
    // "addition" is not a whole-word match for "add".
    expect(r.references.some((x) => x.text.includes("addition"))).toBe(false);
    await expect(findReferences(code, "a.*")).rejects.toThrow(/identifier/);
  });

  it("treats a negative, zero or non-finite max as a bounded limit, never as slice-from-the-end", async () => {
    const code = new CodebaseService(dir);
    const all = (await findReferences(code, "add")).references.length;
    expect(all).toBeGreaterThan(1);
    expect((await findReferences(code, "add", -1)).references).toHaveLength(1);
    expect((await findReferences(code, "add", 0)).references).toHaveLength(1);
    expect((await findReferences(code, "add", Number.NaN)).references).toHaveLength(all);
  });
});

describe("generate tests", () => {
  it("builds a task naming the file and the framework", () => {
    expect(testsInstruction("src/a.ts")).toContain("src/a.ts");
    expect(testsInstruction("src/a.ts", "vitest")).toContain("Use vitest.");
  });
});

describe("fix and docstring tasks", () => {
  it("builds bounded instructions", async () => {
    const { fixInstruction, DOCSTRING_INSTRUCTION } = await import("../src/code-assist.js");
    const t = fixInstruction({ message: "TS2322: nope", line: 7, code: "TS2322" });
    expect(t).toContain("line 7");
    expect(t).toContain("TS2322: nope");
    expect(fixInstruction({ message: "x".repeat(5000) }).length).toBeLessThan(1400);
    expect(DOCSTRING_INSTRUCTION).toContain("Do not change any code");
  });
});

describe("refactor tasks", () => {
  it("builds bounded refactor instructions and rejects unknown kinds", async () => {
    const { refactorInstruction } = await import("../src/code-assist.js");
    expect(refactorInstruction("extract-function", { name: "parse$Row; rm -rf", startLine: 4, endLine: 9 })).toContain("lines 4-9");
    expect(refactorInstruction("extract-function", { name: "parseRow" })).toContain("named parseRow");
    expect(refactorInstruction("translate", {})).toBeUndefined();
    expect(refactorInstruction("translate", { language: "Python" })).toContain("to Python");
    expect(refactorInstruction("simplify")).toContain("without changing behaviour");
    expect(refactorInstruction("nope")).toBeUndefined();
  });
});
