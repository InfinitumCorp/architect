import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CodebaseService } from "../src/code.js";
import { findTodos, parseTodo } from "../src/code-assist.js";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "code-todos-"));
  await mkdir(path.join(dir, "private"));
  await writeFile(path.join(dir, "a.ts"), "const x = 1; // TODO: wire this up\nconst todo = 'TODO in a string';\n// FIXME(bob) crash on empty\n");
  await writeFile(path.join(dir, "b.py"), "# HACK: temporary\n");
  await writeFile(path.join(dir, "c.html"), "<!-- BUG layout breaks -->\n");
  await writeFile(path.join(dir, ".architectignore"), "private\n");
  await writeFile(path.join(dir, "private", "p.ts"), "// TODO secret plan\n");
});
afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe("TODO scan", () => {
  it("parses only comment tags", () => {
    expect(parseTodo("x(); // TODO: later")).toEqual({ tag: "TODO", text: "later" });
    expect(parseTodo("<!-- BUG layout breaks -->")).toEqual({ tag: "BUG", text: "layout breaks" });
    expect(parseTodo("const s = 'TODO';")).toBeUndefined();
  });
  it("finds tagged comments, counts them, and hides AI-ignored files", async () => {
    const r = await findTodos(new CodebaseService(dir));
    expect(r.todos.map((t) => `${t.path}:${t.line}:${t.tag}`).sort()).toEqual(["a.ts:1:TODO", "a.ts:3:FIXME", "b.py:1:HACK", "c.html:1:BUG"]);
    expect(r.counts).toEqual({ TODO: 1, FIXME: 1, HACK: 1, BUG: 1 });
    expect(JSON.stringify(r)).not.toContain("secret plan");
    expect((await findTodos(new CodebaseService(dir), 2)).todos).toHaveLength(2);
  });
});
