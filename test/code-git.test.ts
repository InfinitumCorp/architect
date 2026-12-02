import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CodebaseService } from "../src/code.js";
import { gitBlame, gitBranches, gitLog, gitStatus, parseBlame, parseStatus } from "../src/code-git.js";

let dir: string;
const git = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=Tess", "-c", "commit.gpgsign=false", ...a], { cwd: dir });

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "code-git-"));
  git("init", "-q", "-b", "main");
  await writeFile(path.join(dir, "a.txt"), "one\ntwo\n");
  git("add", "."); git("commit", "-qm", "first");
  await writeFile(path.join(dir, "a.txt"), "one\nTWO\n");
  git("commit", "-qam", "change second line");
  await writeFile(path.join(dir, "a.txt"), "one\nTWO\nthree\n");
  await writeFile(path.join(dir, "new.txt"), "x");
  await writeFile(path.join(dir, ".architectignore"), "secret.txt\n");
  await writeFile(path.join(dir, "secret.txt"), "s");
});
afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe("source control (read-only)", () => {
  it("reports status, hiding AI-ignored files", async () => {
    const s = await gitStatus(new CodebaseService(dir));
    expect(s).toMatchObject({ git: true, branch: "main", clean: false });
    const names = s.files.map((f) => f.path);
    expect(names).toContain("a.txt");
    expect(names).toContain("new.txt");
    expect(names).not.toContain("secret.txt");
    expect(s.files.find((f) => f.path === "new.txt")).toMatchObject({ index: "?", worktree: "?" });
  });
  it("lists branches and history, per file too", async () => {
    const c = new CodebaseService(dir);
    expect((await gitBranches(c)).branches).toEqual([expect.objectContaining({ name: "main", current: true, subject: "change second line" })]);
    const log = await gitLog(c);
    expect(log.commits.map((x) => x.subject)).toEqual(["change second line", "first"]);
    expect((await gitLog(c, { path: "a.txt", max: 1 })).commits).toHaveLength(1);
  });
  it("blames lines", async () => {
    const b = await gitBlame(new CodebaseService(dir), "a.txt");
    expect(b.lines.map((l) => [l.line, l.summary, l.author])).toEqual([[1, "first", "Tess"], [2, "change second line", "Tess"], [3, expect.any(String), "Not Committed Yet"]]);
  });
  it("refuses paths outside the project and AI-ignored files", async () => {
    const c = new CodebaseService(dir);
    await expect(gitBlame(c, "../x")).rejects.toThrow();
    await expect(gitBlame(c, "secret.txt")).rejects.toThrow(/excluded from AI/);
  });
  it("is not a repository outside git", async () => {
    const plain = await mkdtemp(path.join(tmpdir(), "code-nogit-"));
    try {
      expect(await gitStatus(new CodebaseService(plain))).toMatchObject({ git: false, clean: true, files: [] });
    } finally { await rm(plain, { recursive: true, force: true }); }
  });
  it("parses porcelain", () => {
    expect(parseStatus("## main...origin/main [ahead 2, behind 1]\0R  new.txt\0old.txt\0 M b.txt\0")).toMatchObject({
      branch: "main", upstream: "origin/main", ahead: 2, behind: 1,
      files: [{ path: "new.txt", renamedFrom: "old.txt", index: "R" }, { path: "b.txt", worktree: "M" }],
    });
    expect(parseBlame("abcdef12 1 1 1\nauthor A\nauthor-time 0\nsummary s\n\tline")).toEqual([{ line: 1, sha: "abcdef12", author: "A", date: "1970-01-01T00:00:00.000Z", summary: "s" }]);
  });
});
