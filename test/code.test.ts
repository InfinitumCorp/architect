import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CodebaseService, parseFileBlocks } from "../src/code.js";
import type { Brain, TurnRequest, TurnResult } from "../src/brain.js";
import { toolUse } from "./helpers.js";

/** A brain that plays back one scripted turn (write_file + explain blocks). */
function scripted(blocks: () => TurnResult["content"]): Brain {
  return {
    model: "stub",
    async compose() {
      return { draft: {} as never };
    },
    async turn(_req: TurnRequest): Promise<TurnResult> {
      return { content: blocks(), stop_reason: "tool_use" };
    },
  };
}

describe("CodebaseService", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "code-"));
    await mkdir(path.join(dir, "src"), { recursive: true });
    await writeFile(path.join(dir, "src", "a.ts"), "export const a = 1;\n");
    await writeFile(path.join(dir, "README.md"), "# demo\n");
    await mkdir(path.join(dir, "node_modules", "x"), { recursive: true });
    await writeFile(path.join(dir, "node_modules", "x", "i.js"), "ignore");
  });
  afterAll(async () => rm(dir, { recursive: true, force: true }));

  it("lists a tree, folders first, skipping node_modules", async () => {
    const svc = new CodebaseService(dir);
    const tree = await svc.tree("", 2);
    const names = tree.map((n) => n.name);
    expect(names).toContain("src");
    expect(names).toContain("README.md");
    expect(names).not.toContain("node_modules");
    expect(tree[0].type).toBe("dir"); // folders first
  });

  it("reads and writes a file, keeping it inside the project", async () => {
    const svc = new CodebaseService(dir);
    const f = await svc.read("src/a.ts");
    expect(f.content).toContain("export const a = 1;");
    const w = await svc.write("src/a.ts", "export const a = 2;\n");
    expect(w.diff).toContain("-export const a = 1;");
    expect(w.diff).toContain("+export const a = 2;");
    await expect(svc.read("../outside.txt")).rejects.toThrow(/outside the project/);
    await expect(svc.write("../evil.txt", "x")).rejects.toThrow(/outside the project/);
  });

  it("searches file contents and skips node_modules", async () => {
    const svc = new CodebaseService(dir);
    const hits = await svc.search("export const a");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].path).toBe("src/a.ts");
    expect(hits[0].line).toBe(1);
    // No matches inside skipped folders.
    expect((await svc.search("ignore")).length).toBe(0);
    // Empty query returns nothing.
    expect((await svc.search("")).length).toBe(0);
  });

  it("runs a regex search, and stops a pattern that backtracks forever instead of freezing", async () => {
    const svc = new CodebaseService(dir);
    const hits = await svc.search("export\\s+const\\s+\\w$|export const a = \\d;", { regex: true });
    expect(hits.map((h) => [h.path, h.line])).toContainEqual(["src/a.ts", 1]);
    expect((await svc.search("ignore", { regex: true })).length).toBe(0);
    await expect(svc.search("[", { regex: true })).rejects.toThrow(/invalid search pattern/);
    await writeFile(path.join(dir, "evil.txt"), `${"a".repeat(40)}b\n`);
    try {
      const started = Date.now();
      await expect(svc.search("(a+)+$", { regex: true, timeoutMs: 500 })).rejects.toThrow(/took too long/);
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      await rm(path.join(dir, "evil.txt"), { force: true });
    }
  });

  it("diffs the working tree against the last commit, and reports non-repos", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "code-git-"));
    const run = (args: string[]) =>
      new Promise<void>((res, rej) => execFile("git", args, { cwd: repo }, (e) => (e ? rej(e) : res())));
    try {
      await run(["init", "-q"]);
      await run(["config", "user.email", "t@t.t"]);
      await run(["config", "user.name", "t"]);
      await writeFile(path.join(repo, "f.ts"), "export const a = 1;\n");
      await run(["add", "-A"]);
      await run(["commit", "-qm", "init"]);
      await writeFile(path.join(repo, "f.ts"), "export const a = 2;\n");
      const svc = new CodebaseService(repo);
      const d = await svc.diff("f.ts");
      expect(d.git).toBe(true);
      expect(d.diff).toContain("-export const a = 1;");
      expect(d.diff).toContain("+export const a = 2;");
      // A file git does not track yet is a change too.
      await writeFile(path.join(repo, "new.ts"), "export const b = 1;\nexport const c = 2;");
      const all = await svc.diff();
      expect(all.diff).toContain("diff --git a/new.ts b/new.ts\nnew file mode 100644\n--- /dev/null\n+++ b/new.ts\n@@ -0,0 +1,2 @@\n+export const b = 1;\n+export const c = 2;\n\\ No newline at end of file\n");
      expect(all.truncated).toBeUndefined();
      expect((await svc.diff("f.ts")).diff).not.toContain("new.ts");
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
    // A plain (non-git) folder reports no history rather than throwing.
    const plain = await new CodebaseService(dir).diff();
    expect(plain.git).toBe(false);
    expect(plain.diff).toBe("");
  });

  it("proposes an inline edit without writing", async () => {
    const svc = new CodebaseService(dir, {
      brain: scripted(() => [
        toolUse("write_file", { path: "src/a.ts", content: "export const a = 99;\n" }),
        toolUse("explain", { note: "set a to 99" }),
      ]),
    });
    const before = await readFile(path.join(dir, "src", "a.ts"), "utf8");
    const prop = await svc.proposeEdit({ path: "src/a.ts", instruction: "set a to 99" });
    expect(prop.after).toContain("99");
    expect(prop.note).toBe("set a to 99");
    expect(prop.diff).toContain("+export const a = 99;");
    // Nothing written until accepted.
    expect(await readFile(path.join(dir, "src", "a.ts"), "utf8")).toBe(before);
  });

  it("parses fenced file blocks from prose (weak-model fallback)", () => {
    const text = [
      "Here are the files:",
      "",
      "```js src/greet.js",
      "export const greet = (n) => `hi ${n}`;",
      "```",
      "",
      "**src/greet.test.js**",
      "```js",
      "import { greet } from './greet.js';",
      "```",
      "",
      "```js",
      "// src/third.js",
      "export const x = 1;",
      "```",
    ].join("\n");
    const blocks = parseFileBlocks(text);
    expect(blocks.map((b) => b.path)).toEqual(["src/greet.js", "src/greet.test.js", "src/third.js"]);
    expect(blocks[0].content).toContain("export const greet");
    expect(blocks[2].content).not.toContain("// src/third.js"); // leading path comment stripped
  });

  it("proposes a multi-file composer change", async () => {
    const svc = new CodebaseService(dir, {
      brain: scripted(() => [
        toolUse("write_file", { path: "src/a.ts", content: "export const a = 3;\n" }),
        toolUse("write_file", { path: "src/b.ts", content: "export const b = 4;\n" }),
        toolUse("explain", { note: "add b" }),
      ]),
    });
    const prop = await svc.proposeComposer({ instruction: "add b", context: ["src/a.ts"] });
    expect(prop.files?.length).toBe(2);
    expect(prop.files?.map((f) => f.path)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(prop.note).toBe("add b");
  });
});
