import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CodebaseService } from "../src/code.js";
import { WorkspaceInstrument } from "../src/instruments/workspace.js";
import { loadRules, parseRule, ruleMatches, rulesPrompt } from "../src/project-rules.js";

const NL = String.fromCharCode(10);
const lines = (...l: string[]) => l.join(NL);

describe("rule frontmatter", () => {
  it("reads description, globs (inline, bracketed or listed) and alwaysApply", () => {
    const a = parseRule("a.mdc", lines("---", "description: API handlers", "globs: src/api/**, *.handler.ts", "alwaysApply: false", "---", "Return JSON."));
    expect(a).toMatchObject({ description: "API handlers", globs: ["src/api/**", "*.handler.ts"], alwaysApply: false, body: "Return JSON." });
    const b = parseRule("b.mdc", lines("---", 'globs: ["**/*.test.ts"]', "---", "Use vitest."));
    expect(b.globs).toEqual(["**/*.test.ts"]);
    const c = parseRule("c.mdc", lines("---", "globs:", "  - web/**", "  - '*.css'", "alwaysApply: true", "---", "x"));
    expect(c).toMatchObject({ globs: ["web/**", "*.css"], alwaysApply: true });
    expect(parseRule("legacy.md", "Plain rule.")).toMatchObject({ alwaysApply: true, body: "Plain rule." });
  });

  it("does not stretch an empty block or an opening horizontal rule to a later ---", () => {
    const empty = parseRule("e.mdc", lines("---", "---", "Use tabs.", "---", "More"));
    expect(empty.body).toBe(lines("Use tabs.", "---", "More"));
    const rule = parseRule("hr.md", lines("---", "Use tabs.", "---", "More"));
    expect(rule).toMatchObject({ alwaysApply: true, body: lines("---", "Use tabs.", "---", "More") });
    const normal = parseRule("n.mdc", lines("---", "alwaysApply: true", "---", "A", "---", "B"));
    expect(normal).toMatchObject({ alwaysApply: true, body: lines("A", "---", "B") });
  });

  it("matches globs like Cursor", () => {
    const r = parseRule("r.mdc", lines("---", "globs: src/api/**, *.handler.ts", "---", "x"));
    expect(ruleMatches(r, "src/api/users.ts")).toBe(true);
    expect(ruleMatches(r, "lib/pay.handler.ts")).toBe(true);
    expect(ruleMatches(r, "src/web/app.ts")).toBe(false);
  });
});

describe("rules in prompts", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "rules-"));
    await mkdir(path.join(dir, ".cursor", "rules"), { recursive: true });
    await mkdir(path.join(dir, ".architect", "rules"), { recursive: true });
    await writeFile(path.join(dir, ".cursor", "rules", "always.mdc"), lines("---", "alwaysApply: true", "---", "RULE-ALWAYS"));
    await writeFile(path.join(dir, ".cursor", "rules", "api.mdc"), lines("---", "description: API handlers", "globs: src/api/**", "---", "RULE-API"));
    await writeFile(path.join(dir, ".architect", "rules", "release.md"), lines("---", "description: How to cut a release", "---", "RULE-RELEASE"));
    await writeFile(path.join(dir, "AGENTS.md"), "RULE-AGENTS");
  });
  afterAll(async () => rm(dir, { recursive: true, force: true }));

  it("includes always and matching rules in full and lists the rest", async () => {
    const rules = await loadRules(dir);
    expect(rules.map((r) => r.path)).toEqual([".architect/rules/release.md", ".cursor/rules/always.mdc", ".cursor/rules/api.mdc"]);
    const forApi = rulesPrompt(rules, ["src/api/users.ts"]);
    expect(forApi).toContain("RULE-ALWAYS");
    expect(forApi).toContain("RULE-API");
    expect(forApi).not.toContain("RULE-RELEASE");
    expect(forApi).toContain("- .architect/rules/release.md: How to cut a release");
    const elsewhere = rulesPrompt(rules, ["web/app.js"]);
    expect(elsewhere).not.toContain("RULE-API");
    expect(elsewhere).toContain("- .cursor/rules/api.mdc: API handlers (for files matching src/api/**)");
  });

  it("gives agent runs the always rules and an index, and IDE edits the rules for their files", async () => {
    const run = await new WorkspaceInstrument(dir).projectRules();
    expect(run).toContain("RULE-AGENTS");
    expect(run).toContain("RULE-ALWAYS");
    expect(run).not.toContain("RULE-API");
    expect(run).toContain(".cursor/rules/api.mdc: API handlers");
    const code = new CodebaseService(dir);
    const edit = await code.rulesFor(["src/api/users.ts"]);
    expect(edit).toContain("RULE-AGENTS");
    expect(edit).toContain("RULE-API");
    expect(edit).not.toContain("release.md");
    expect(await code.rulesFor(["web/app.js"])).not.toContain("RULE-API");
  });
});
