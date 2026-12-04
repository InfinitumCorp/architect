import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CodebaseService } from "../src/code.js";
import { projectStats } from "../src/code-assist.js";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "code-stats-"));
  await mkdir(path.join(dir, "private"));
  await mkdir(path.join(dir, "src"));
  await writeFile(path.join(dir, "src", "a.ts"), "const a = 1;\n\nexport { a };\n");
  await writeFile(path.join(dir, "b.py"), "print(1)\n");
  await writeFile(path.join(dir, "notes.txt"), "not counted\n");
  await writeFile(path.join(dir, ".architectignore"), "private\n");
  await writeFile(path.join(dir, "private", "p.ts"), "secret();\nsecret();\n");
});
afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe("project stats", () => {
  it("counts lines per language and hides AI-ignored files", async () => {
    const r = await projectStats(new CodebaseService(dir));
    const ts = r.languages.find((l) => l.language === "TypeScript")!;
    expect(ts).toMatchObject({ files: 1, lines: 3, blank: 1 });
    expect(r.languages.map((l) => l.language)).toEqual(["TypeScript", "Python"]);
    expect(r.totals.files).toBe(2);
    expect(r.truncated).toBe(false);
  });
  it("stops at the file cap", async () => {
    const r = await projectStats(new CodebaseService(dir), 1);
    expect(r.truncated).toBe(true);
    expect(r.totals.files).toBe(1);
  });
});
