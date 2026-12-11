import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CodebaseService } from "../src/code.js";
import { renameSymbol } from "../src/code-assist.js";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "rename-"));
  await mkdir(path.join(dir, "src"), { recursive: true });
  await writeFile(path.join(dir, "src", "a.ts"), "export function add(a: number, b: number) {\n  return a + b;\n}\n");
  await writeFile(path.join(dir, "src", "b.ts"), 'import { add } from "./a";\nconst addend = add(1, 2);\nconst $add = 1; // address add\n');
  await writeFile(path.join(dir, "src", "c.ts"), "export const other = 1;\n");
});
afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe("rename symbol", () => {
  it("renames whole words only, across files, and writes nothing", async () => {
    const p = await renameSymbol(new CodebaseService(dir), "add", "sum");
    expect(p.files.map((f) => f.path).sort()).toEqual(["src/a.ts", "src/b.ts"]);
    const b = p.files.find((f) => f.path === "src/b.ts")!;
    expect(b.after).toBe('import { sum } from "./a";\nconst addend = sum(1, 2);\nconst $add = 1; // address sum\n');
    expect(b.occurrences).toBe(3);
    expect(p.occurrences).toBe(4);
    expect(b.diff).toContain("sum");
    const again = await new CodebaseService(dir).read("src/a.ts");
    expect(again.content).toContain("function add(");
  });

  it("rejects non-identifiers and no-op renames", async () => {
    const code = new CodebaseService(dir);
    await expect(renameSymbol(code, "a b", "x")).rejects.toThrow(/identifier/);
    await expect(renameSymbol(code, "add", "add")).rejects.toThrow(/same/);
  });
});
