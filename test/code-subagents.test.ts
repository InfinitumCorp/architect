import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CodebaseService } from "../src/code.js";
import { cleanQuestions, parseSubtasks, runSubagents, SPLIT_SYSTEM, SUBAGENT_SYSTEM, SYNTH_SYSTEM } from "../src/code-subagents.js";
import type { Brain, TurnRequest, TurnResult } from "../src/brain.js";
import { text } from "./helpers.js";

/** A stub brain that answers by role (split, subagent, synthesis) and records every request. */
function roleBrain(seen: TurnRequest[], opts: { split?: string; failOn?: string } = {}): Brain {
  return {
    model: "stub",
    async compose() { return { draft: {} as never }; },
    async turn(req: TurnRequest): Promise<TurnResult> {
      seen.push(req);
      const user = String(req.messages[0]?.content ?? "");
      if (req.system === SPLIT_SYSTEM) return { content: [text(opts.split ?? '["Where is loginUser defined?","Who calls loginUser?"]')], stop_reason: "end_turn" };
      if (req.system === SYNTH_SYSTEM) return { content: [text("## Answer\nloginUser lives in login.ts.\n### Findings\n- login.ts:1-1\n### Gaps\n- none")], stop_reason: "end_turn" };
      if (req.system === SUBAGENT_SYSTEM) {
        if (opts.failOn && user.includes(opts.failOn)) throw new Error("model timeout");
        return { content: [text("- loginUser is exported from `login.ts:1-1`")], stop_reason: "end_turn" };
      }
      throw new Error("unexpected role");
    },
  };
}

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "code-subagents-"));
  await writeFile(path.join(dir, "login.ts"), "export function loginUser(name: string) { return name; }\n");
  await writeFile(path.join(dir, "secret.ts"), "export const loginSecret = 'loginUser token'; // loginUser\n");
  await writeFile(path.join(dir, ".architectignore"), "secret.ts\n");
});
afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe("parallel research subagents", () => {
  it("parses a JSON list of questions, fenced or embedded in prose, de-duplicated and capped at four", () => {
    expect(parseSubtasks('```json\n["a?","b?","a?"," ","c?","d?","e?"]\n```')).toEqual(["a?", "b?", "c?", "d?"]);
    expect(parseSubtasks('Here you go: ["x?","y?"] thanks')).toEqual(["x?", "y?"]);
    expect(parseSubtasks("not json")).toEqual([]);
    expect(parseSubtasks('{"q":1}')).toEqual([]);
    expect(cleanQuestions([1, null, "  ok?  "])).toEqual(["ok?"]);
  });

  it("splits the task with the model, researches each part over project passages, and synthesizes", async () => {
    const seen: TurnRequest[] = [];
    const r = await runSubagents(new CodebaseService(dir), roleBrain(seen), { task: "Explain loginUser" });
    expect(r.answer).toBe("## Answer\nloginUser lives in login.ts.\n### Findings\n- login.ts:1-1\n### Gaps\n- none");
    expect(r.subagents.map((s) => s.question)).toEqual(["Where is loginUser defined?", "Who calls loginUser?"]);
    expect(r.subagents.every((s) => !s.error)).toBe(true);
    expect(r.files).toEqual(["login.ts"]);
    // The subagents never saw the AI-ignored file.
    const subagentReqs = seen.filter((q) => q.system === SUBAGENT_SYSTEM);
    expect(subagentReqs.length).toBe(2);
    expect(subagentReqs.every((q) => !String(q.messages[0]?.content).includes("loginSecret"))).toBe(true);
  });

  it("uses the questions given and skips the split turn", async () => {
    const seen: TurnRequest[] = [];
    const r = await runSubagents(new CodebaseService(dir), roleBrain(seen), { task: "x", subtasks: ["Where is loginUser?"] });
    expect(seen.some((q) => q.system === SPLIT_SYSTEM)).toBe(false);
    expect(r.subagents).toHaveLength(1);
  });

  it("reports a failing subagent in place and still answers from the others", async () => {
    const r = await runSubagents(new CodebaseService(dir), roleBrain([], { failOn: "Who calls" }), { task: "x" });
    const failed = r.subagents.find((s) => s.question === "Who calls loginUser?");
    expect(failed?.error).toBe("model timeout");
    expect(r.answer).toContain("## Answer");
  });

  it("fails when every subagent fails, and when the task is empty", async () => {
    await expect(runSubagents(new CodebaseService(dir), roleBrain([], { split: '["a?"]', failOn: "a?" }), { task: "x" })).rejects.toThrow(/every research subagent failed/);
    await expect(runSubagents(new CodebaseService(dir), roleBrain([]), { task: "  " })).rejects.toThrow(/task is required/);
  });

  it("falls back to the whole task when the split returns nothing usable", async () => {
    const seen: TurnRequest[] = [];
    const r = await runSubagents(new CodebaseService(dir), roleBrain(seen, { split: "nope" }), { task: "Where is loginUser?" });
    expect(r.subagents.map((s) => s.question)).toEqual(["Where is loginUser?"]);
  });
});
