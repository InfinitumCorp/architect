import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CodebaseService } from "../src/code.js";
import { dropIgnored } from "../src/code-assist.js";
import { searchSymbols } from "../src/code-symbols.js";
import { isIgnored, parseIgnore } from "../src/ignore.js";
import { expandMentions, MENTION_MARK } from "../src/mentions.js";

describe("ignore patterns", () => {
  const rules = parseIgnore("# secrets\n.env\nsecrets/\n/config/*.json\n**/*.pem\n!config/public.json\n");
  it.each([
    [".env", true],
    ["app/.env", true],
    ["secrets/key.txt", true],
    ["config/prod.json", true],
    ["config/public.json", false],
    ["app/config/prod.json", false],
    ["deep/a/b/cert.pem", true],
    ["src/index.ts", false],
  ])("%s → %s", (p, want) => expect(isIgnored(rules, p)).toBe(want));
  it("collapses repeated ** so hostile patterns stay fast", () => {
    const hostile = parseIgnore(`${"**/".repeat(40)}x`);
    const started = Date.now();
    expect(isIgnored(hostile, `${"a/".repeat(2000)}y`)).toBe(false);
    expect(isIgnored(hostile, "deep/er/x")).toBe(true);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("matches folder-only rules on the folder itself", () => {
    expect(isIgnored(rules, "secrets", true)).toBe(true);
    expect(isIgnored(rules, "secrets", false)).toBe(false);
  });
});

describe("AI ignore across the IDE", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "ignore-"));
    await mkdir(path.join(dir, "private"), { recursive: true });
    await writeFile(path.join(dir, ".cursorignore"), "private/\n");
    await writeFile(path.join(dir, "private", "keys.ts"), "export function secretKey() { return 'SECRET-123'; }\n");
    await writeFile(path.join(dir, "open.ts"), "export function openThing() { return 'SECRET-123'; }\n");
  });
  afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  it("keeps ignored files out of search, symbols, mentions, inline edit and review diffs", async () => {
    const code = new CodebaseService(dir);
    expect((await code.search("SECRET-123")).map((h) => h.path)).toEqual(["open.ts"]);
    expect((await searchSymbols(code, "secret")).map((s) => s.name)).toEqual([]);
    expect((await searchSymbols(code, "open")).map((s) => s.name)).toEqual(["openThing"]);
    const goal = await expandMentions("look at @private/keys.ts and @open.ts", dir);
    expect(goal.split(MENTION_MARK)[1]).not.toContain("secretKey");
    expect(goal.split(MENTION_MARK)[1]).toContain("openThing");
    await expect(code.proposeEdit({ path: "private/keys.ts", instruction: "x" })).rejects.toThrow(/excluded from AI/);
    // The editor itself can still open it.
    expect((await code.read("private/keys.ts")).content).toContain("secretKey");
    // Agent runs: the workspace instrument refuses to read it and leaves it out of search.
    const { WorkspaceInstrument } = await import("../src/instruments/workspace.js");
    const ws = new WorkspaceInstrument(dir);
    const ctx = { runId: "r", stepId: "s", runDir: dir, putFile: async () => {}, addEvidence: (e: unknown) => e } as never;
    expect((await ws.execute("workspace_read", { path: "private/keys.ts" }, ctx)).isError).toBe(true);
    expect((await ws.execute("workspace_read", { path: "open.ts" }, ctx)).text).toContain("openThing");
    expect((await ws.execute("workspace_search", { pattern: "SECRET-123" }, ctx)).text).toBe("open.ts:1: export function openThing() { return 'SECRET-123'; }");
    const diff = "diff --git a/private/keys.ts b/private/keys.ts\n+leak\ndiff --git a/open.ts b/open.ts\n+fine\n";
    expect(dropIgnored(diff, (p) => isIgnored(parseIgnore("private/"), p))).toBe("diff --git a/open.ts b/open.ts\n+fine\n");
  });
});
