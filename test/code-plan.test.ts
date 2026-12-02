import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CodebaseService } from "../src/code.js";
import { planTask } from "../src/code-assist.js";
import type { Brain, TurnRequest, TurnResult } from "../src/brain.js";
import { text } from "./helpers.js";

const brainOf = (answer: string, seen: TurnRequest[] = []): Brain => ({
  model: "stub",
  async compose() { return { draft: {} as never }; },
  async turn(req: TurnRequest): Promise<TurnResult> { seen.push(req); return { content: [text(answer)], stop_reason: "end_turn" }; },
});

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "code-plan-"));
  await writeFile(path.join(dir, "login.ts"), "export function loginUser(name: string) { return name; }\n");
  await writeFile(path.join(dir, "secret.ts"), "export const loginSecret = 'x'; // loginUser\n");
  await writeFile(path.join(dir, ".architectignore"), "secret.ts\n");
});
afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe("plan mode", () => {
  it("plans from project passages, leaving AI-ignored files out", async () => {
    const seen: TurnRequest[] = [];
    const r = await planTask(new CodebaseService(dir), brainOf("```md\n## Plan\n1. edit login.ts\n```", seen), { request: "add rate limit to loginUser" });
    expect(r.plan).toBe("## Plan\n1. edit login.ts");
    expect(r.files).toEqual(["login.ts"]);
    const prompt = JSON.stringify(seen[0]!.messages);
    expect(prompt).toContain("loginUser");
    expect(prompt).not.toContain("loginSecret");
    expect(seen[0]!.tools).toEqual([]);
  });
  it("includes given files and refuses ignored or outside ones", async () => {
    const c = new CodebaseService(dir);
    const r = await planTask(c, brainOf("## Plan"), { request: "refactor", context: ["login.ts"] });
    expect(r.files).toContain("login.ts");
    await expect(planTask(c, brainOf("## Plan"), { request: "x", context: ["secret.ts"] })).rejects.toThrow(/excluded from AI/);
    await expect(planTask(c, brainOf("## Plan"), { request: "x", context: ["../x"] })).rejects.toThrow();
    await expect(planTask(c, brainOf("## Plan"), { request: "  " })).rejects.toThrow(/required/);
    await expect(planTask(c, brainOf(""), { request: "x" })).rejects.toThrow(/did not return/);
  });
});
