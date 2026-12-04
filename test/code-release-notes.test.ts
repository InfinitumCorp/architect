import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CodebaseService } from "../src/code.js";
import { releaseNotes } from "../src/code-assist.js";
import type { Brain, TurnRequest, TurnResult } from "../src/brain.js";
import { text } from "./helpers.js";

function brainOf(answer: string, seen: TurnRequest[] = []): Brain {
  return {
    model: "stub",
    async compose() { return { draft: {} as never }; },
    async turn(req: TurnRequest): Promise<TurnResult> { seen.push(req); return { content: [text(answer)], stop_reason: "end_turn" }; },
  };
}

let dir: string;
const git = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...a], { cwd: dir });

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "assist-rel-"));
  git("init", "-q");
  await writeFile(path.join(dir, "a.txt"), "1\n");
  git("add", "."); git("commit", "-qm", "first commit"); git("tag", "v1");
  await writeFile(path.join(dir, "a.txt"), "2\n");
  git("commit", "-qam", "Add login screen");
  await writeFile(path.join(dir, "a.txt"), "3\n");
  git("commit", "-qam", "Fix crash on launch");
});
afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe("release notes", () => {
  it("summarises commits since the latest tag", async () => {
    const seen: TurnRequest[] = [];
    const r = await releaseNotes(new CodebaseService(dir), brainOf("```md\n## Release notes\n- x\n```", seen));
    expect(r).toMatchObject({ from: "v1", to: "HEAD", commits: 2, empty: false, git: true, notes: "## Release notes\n- x" });
    const prompt = JSON.stringify(seen[0]!.messages);
    expect(prompt).toContain("Add login screen");
    expect(prompt).not.toContain("first commit");
  });

  it("rejects unsafe refs and reports an empty range", async () => {
    const code = new CodebaseService(dir);
    expect((await releaseNotes(code, brainOf("x"), { from: "--output=x" })).empty).toBe(true);
    expect((await releaseNotes(code, brainOf("x"), { from: "HEAD" })).empty).toBe(true);
  });
});
