import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CodebaseService } from "../src/code.js";
import { projectOverview } from "../src/code-assist.js";
import type { Brain, TurnRequest, TurnResult } from "../src/brain.js";
import { text } from "./helpers.js";

const brainOf = (answer: string, seen: TurnRequest[] = []): Brain => ({
  model: "stub",
  async compose() { return { draft: {} as never }; },
  async turn(req: TurnRequest): Promise<TurnResult> { seen.push(req); return { content: [text(answer)], stop_reason: "end_turn" }; },
});

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "code-overview-"));
  await mkdir(path.join(dir, "src"));
  await writeFile(path.join(dir, "src", "main.ts"), "export {};\n");
  await writeFile(path.join(dir, "README.md"), "# Demo app\n");
  await writeFile(path.join(dir, "package.json"), '{"scripts":{"test":"vitest"}}');
  await writeFile(path.join(dir, "Makefile"), "SECRETTARGET:\n");
  await writeFile(path.join(dir, ".architectignore"), "Makefile\nprivate\n");
  await mkdir(path.join(dir, "private"));
  await writeFile(path.join(dir, "private", "keys.ts"), "x\n");
});
afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe("project overview", () => {
  it("summarises the tree and key files, leaving AI-ignored ones out", async () => {
    const seen: TurnRequest[] = [];
    const r = await projectOverview(new CodebaseService(dir), brainOf("```md\n## Overview\nDemo\n```", seen));
    expect(r.overview).toBe("## Overview\nDemo");
    expect(r.files).toEqual(["README.md", "package.json"]);
    const prompt = JSON.stringify(seen[0]!.messages);
    expect(prompt).toContain("Demo app");
    expect(prompt).toContain("src/");
    expect(prompt).not.toContain("SECRETTARGET");
    expect(prompt).not.toContain("keys.ts");
    expect(seen[0]!.tools).toEqual([]);
  });
  it("fails when the model returns nothing", async () => {
    await expect(projectOverview(new CodebaseService(dir), brainOf(""))).rejects.toThrow(/did not return/);
  });
});
