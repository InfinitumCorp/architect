import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readRuleFile } from "../src/instruments/workspace.js";

describe("rule files", () => {
  let base: string;
  beforeEach(async () => { base = await mkdtemp(path.join(tmpdir(), "rule-links-")); });
  afterEach(async () => rm(base, { recursive: true, force: true }));

  const tryLink = async (target: string, at: string) => symlink(target, at, "file").then(() => true, () => false);

  it("reads a plain rule file and treats a missing one as empty", async () => {
    const root = path.join(base, "project");
    await mkdir(root);
    await writeFile(path.join(root, "AGENTS.md"), "Use tabs.");
    expect(await readRuleFile(root, "AGENTS.md")).toBe("Use tabs.");
    expect(await readRuleFile(root, "CLAUDE.md")).toBe("");
  });

  it("never follows a rule file link out of the project, but follows one inside it", async (ctx) => {
    const root = path.join(base, "project");
    await mkdir(root);
    await writeFile(path.join(base, "credentials"), "aws_secret_access_key=XYZ");
    await writeFile(path.join(root, "AGENTS.md"), "Use tabs.");
    if (!(await tryLink(path.join(base, "credentials"), path.join(root, "ARCHITECT.md")))) return ctx.skip(); // no symlink rights here
    await tryLink(path.join(root, "AGENTS.md"), path.join(root, "CLAUDE.md"));
    expect(await readRuleFile(root, "ARCHITECT.md")).toBe("");
    expect(await readRuleFile(root, "CLAUDE.md")).toBe("Use tabs.");
  });
});
