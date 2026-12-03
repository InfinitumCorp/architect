import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CodebaseService } from "../src/code.js";
import { ignoreStatus } from "../src/code-ignore.js";

describe("ignore status", () => {
  it("reports ignored paths, lists ignore files, refuses escapes and empty input", async () => {
    const d = await mkdtemp(path.join(tmpdir(), "ign-"));
    await mkdir(path.join(d, "secrets"));
    await writeFile(path.join(d, "secrets", "k.txt"), "x");
    await writeFile(path.join(d, "a.ts"), "x");
    await writeFile(path.join(d, ".architectignore"), "secrets/\n");
    try {
      const code = new CodebaseService(d);
      const r = await ignoreStatus(code, ["a.ts", "secrets/k.txt", "secrets", "missing.ts"]);
      expect(r.statuses.map((s) => `${s.path}:${s.ignored}`)).toEqual(["a.ts:false", "secrets/k.txt:true", "secrets:true", "missing.ts:false"]);
      expect(r.files).toEqual([".architectignore"]);
      await expect(ignoreStatus(code, ["../x"])).rejects.toThrow();
      await expect(ignoreStatus(code, [])).rejects.toThrow(/required/);
      await expect(ignoreStatus(code, Array(101).fill("a.ts"))).rejects.toThrow(/100/);
    } finally {
      await rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});
