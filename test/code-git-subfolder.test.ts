// Must stay first: stops git discovery at os.tmpdir() so "no repo" cases are machine-independent.
import "./setup/git-ceiling.js";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Brain, TurnRequest } from "../src/brain.js";
import { CodebaseService } from "../src/code.js";
import { prDescription } from "../src/code-assist.js";
import { gitConflicts, gitDiff, gitShow, gitStatus } from "../src/code-git.js";

// A project that is a folder inside a bigger repository, with a git config that changes diff headers.
let repo: string, dir: string;
const git = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=Tess", "-c", "commit.gpgsign=false", ...a], { cwd: repo, stdio: ["ignore", "pipe", "ignore"] });
const put = (rel: string, text: string) => writeFile(path.join(dir, rel), text);

beforeAll(async () => {
  repo = await mkdtemp(path.join(tmpdir(), "code-git-sub-"));
  dir = path.join(repo, "app");
  await mkdir(path.join(dir, "config"), { recursive: true });
  git("init", "-q", "-b", "main");
  git("config", "diff.noprefix", "true");
  await put(".architectignore", "/config/keys.txt\n");
  await put("config/keys.txt", "hidden-one\n");
  await put("файл.txt", "one\n");
  await writeFile(path.join(repo, "outside.txt"), "out\n");
  git("add", "-A"); git("commit", "-qm", "first");
  git("checkout", "-qb", "feat");
  await put("config/keys.txt", "hidden-two\n");
  await put("файл.txt", "two\n");
  git("commit", "-qam", "second");
  await put("config/keys.txt", "hidden-three\n");
  await put("файл.txt", "three\n");
});
afterAll(async () => rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe("source control in a project inside a larger repository", () => {
  it("names files relative to the project and keeps anchored ignore rules", async () => {
    const s = await gitStatus(new CodebaseService(dir));
    expect(s.files.map((f) => f.path)).toEqual(["файл.txt"]);
  });

  it("shows non-ASCII files and leaves ignored ones out of diffs and commits", async () => {
    const code = new CodebaseService(dir);
    for (const patch of [(await gitDiff(code)).patch, (await gitShow(code, "HEAD")).patch]) {
      expect(patch).toContain("b/файл.txt");
      expect(patch).not.toContain("hidden-");
    }
    expect((await gitDiff(code, { path: "файл.txt" })).patch).toContain("+three");
  });

  it("sends no ignored file to the model for a pull request description", async () => {
    let sent = "";
    const brain = { turn: async (req: TurnRequest) => { sent = JSON.stringify(req.messages); return { content: [{ type: "text", text: '{"title":"T","body":"B"}' }] }; } } as unknown as Brain;
    await prDescription(new CodebaseService(dir), brain);
    expect(sent).toContain("+two");
    expect(sent).not.toContain("hidden-");
  });

  it("keeps ignored files out of merge conflicts and merge commits", async () => {
    git("commit", "-qam", "third");
    git("checkout", "-qb", "other", "HEAD~1");
    await put("config/keys.txt", "hidden-other\n");
    await put("файл.txt", "other\n");
    git("commit", "-qam", "other");
    expect(() => git("merge", "feat")).toThrow();
    const code = new CodebaseService(dir);
    expect((await gitConflicts(code)).files).toEqual([{ path: "файл.txt", state: "UU", blocks: 1 }]);
    const conflicted = (await gitDiff(code)).patch;
    expect(conflicted).toContain("diff --cc файл.txt");
    expect(conflicted).not.toContain("hidden-");
    await put("config/keys.txt", "hidden-merged\n");
    await put("файл.txt", "merged\n");
    git("commit", "-qam", "merge");
    const shown = (await gitShow(code, "HEAD")).patch;
    expect(shown).toContain("+merged");
    expect(shown).not.toContain("hidden-");
  });
});
