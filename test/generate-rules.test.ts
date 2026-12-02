import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Brain, TurnRequest, TurnResult } from "../src/brain.js";
import { CodebaseService } from "../src/code.js";
import { toolUse } from "./helpers.js";

function scripted(blocks: () => TurnResult["content"], seen: TurnRequest[] = []): Brain {
  return {
    model: "stub",
    async compose() {
      return { draft: {} as never };
    },
    async turn(req: TurnRequest): Promise<TurnResult> {
      seen.push(req);
      return { content: blocks(), stop_reason: "tool_use" };
    },
  };
}

const RULE = "---\ndescription: Stack and commands\nglobs: \nalwaysApply: true\n---\n- Build with `npm run build`.\n";

describe("Generate rules (Cursor's /Generate Cursor Rules)", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "genrules-"));
    await mkdir(path.join(dir, "src"), { recursive: true });
    await writeFile(path.join(dir, "package.json"), JSON.stringify({ name: "demo", scripts: { build: "tsc" } }));
    await writeFile(path.join(dir, "README.md"), "# demo\n");
    await writeFile(path.join(dir, "secret.env"), "KEY=1");
    await writeFile(path.join(dir, ".architectignore"), "secret.env\nREADME.md\n");
  });
  afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  it("proposes one .architect/rules file from the manifest and layout, writing nothing", async () => {
    const seen: TurnRequest[] = [];
    const svc = new CodebaseService(dir, {
      brain: scripted(() => [
        toolUse("write_file", { path: "src/evil.ts", content: "x" }), // outside the rules folder: dropped
        toolUse("write_file", { path: ".architect/rules/stack.mdc", content: RULE }),
        toolUse("explain", { note: "stack rule" }),
      ], seen),
    });
    const prop = await svc.proposeRules({ instruction: "focus on build", userRules: "Be terse." });
    expect(prop.path.replace(/\\/g, "/")).toBe(".architect/rules/stack.mdc");
    expect(prop.after).toBe(RULE);
    expect(prop.before).toBe("");
    expect(prop.files).toHaveLength(1);
    expect(prop.note).toBe("stack rule");
    const prompt = JSON.stringify(seen[0]!.messages);
    expect(prompt).toContain("package.json");
    expect(prompt).toContain("focus on build");
    expect(prompt).toContain("Be terse.");
    expect(prompt).not.toContain("secret.env"); // ignored files never reach the model
    expect(prompt).not.toContain("# demo");
    expect(seen[0]!.system).toContain(".architect/rules/");
    await expect(stat(path.join(dir, ".architect", "rules", "stack.mdc"))).rejects.toThrow();
  });

  it("uses .cursor/rules when the project already does", async () => {
    await mkdir(path.join(dir, ".cursor", "rules"), { recursive: true });
    await writeFile(path.join(dir, ".cursor", "rules", "old.mdc"), "---\ndescription: old\nalwaysApply: true\n---\nold");
    const seen: TurnRequest[] = [];
    const svc = new CodebaseService(dir, { brain: scripted(() => [toolUse("write_file", { path: ".cursor/rules/new.mdc", content: RULE })], seen) });
    const prop = await svc.proposeRules({});
    expect(prop.path.replace(/\\/g, "/")).toBe(".cursor/rules/new.mdc");
    expect(seen[0]!.system).toContain(".cursor/rules/");
    expect(JSON.stringify(seen[0]!.messages)).toContain("old.mdc");
  });

  it("refuses when the model writes no rule file", async () => {
    const svc = new CodebaseService(dir, { brain: scripted(() => [toolUse("write_file", { path: "src/a.ts", content: "x" })]) });
    await expect(svc.proposeRules({})).rejects.toThrow(/proposed no rule file/);
  });
});
