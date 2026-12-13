// Must stay first: stops git discovery at os.tmpdir() so "no repo" cases are machine-independent.
import "./setup/git-ceiling.js";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CodebaseService } from "../src/code.js";
import { gitBlame, gitBranches, gitDiff, gitLog, gitShow, gitStashes, gitStatus, gitWorktrees, gitWorktreeAdd, gitWorktreeRemove, parseBlame, parseStatus, parseWorktrees } from "../src/code-git.js";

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

describe("merge conflicts", () => {
  it("counts conflict blocks", async () => {
    const { countConflictBlocks } = await import("../src/code-git.js");
    expect(countConflictBlocks("a\n<<<<<<< HEAD\nx\n=======\ny\n>>>>>>> b\n<<<<<<< HEAD\n1\n=======\n2\n>>>>>>> b\n")).toBe(2);
    expect(countConflictBlocks("no markers\n=======\n")).toBe(0);
  });
  it("lists unmerged files after a conflicting merge", async () => {
    const { gitConflicts } = await import("../src/code-git.js");
    const d = await mkdtemp(path.join(tmpdir(), "code-conf-"));
    try {
      const g = (...a: string[]) => { try { return execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=T", "-c", "commit.gpgsign=false", ...a], { cwd: d, stdio: "pipe" }); } catch { return Buffer.from(""); } };
      g("init", "-q", "-b", "main");
      await writeFile(path.join(d, "f.txt"), "base\n"); g("add", "."); g("commit", "-qm", "base");
      g("checkout", "-qb", "other");
      await writeFile(path.join(d, "f.txt"), "other\n"); g("commit", "-qam", "other");
      g("checkout", "-q", "main");
      await writeFile(path.join(d, "f.txt"), "main\n"); g("commit", "-qam", "main");
      g("merge", "other");
      const r = await gitConflicts(new CodebaseService(d));
      expect(r.files).toEqual([{ path: "f.txt", state: "UU", blocks: 1 }]);
      expect((await gitConflicts(new CodebaseService(await mkdtemp(path.join(tmpdir(), "code-nogit-"))))).files).toEqual([]);
    } finally { await rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  });
});

describe("commit view", () => {
  it("shows a commit's header and patch, rejects bad refs", async () => {
    const c = new CodebaseService(dir);
    const v = await gitShow(c, "HEAD");
    expect(v).toMatchObject({ git: true, subject: "change second line", author: "Tess", truncated: false });
    expect(v.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(v.patch).toContain("+TWO");
    await expect(gitShow(c, "--output=x")).rejects.toThrow("invalid ref");
    await expect(gitShow(c, "nope")).rejects.toThrow("unknown ref");
  });
});

describe("working-tree diff", () => {
  it("shows uncommitted changes, per file, staged or not, hiding bad paths", async () => {
    const c = new CodebaseService(dir);
    const d = await gitDiff(c);
    expect(d).toMatchObject({ git: true, staged: false, truncated: false });
    expect(d.patch).toContain("+three");
    expect(d.patch).not.toContain("secret.txt");
    expect((await gitDiff(c, { path: "a.txt" })).patch).toContain("a.txt");
    expect((await gitDiff(c, { staged: true })).patch).toBe("");
    await expect(gitDiff(c, { path: "../x" })).rejects.toThrow("invalid path");
    await expect(gitDiff(c, { path: "--output=x" })).rejects.toThrow("invalid path");
    expect((await gitDiff(new CodebaseService(await mkdtemp(path.join(tmpdir(), "code-nogit-"))))).git).toBe(false);
  });
});

describe("stash list", () => {
  it("lists stashes read-only and reports no repo", async () => {
    const d = await mkdtemp(path.join(tmpdir(), "code-stash-"));
    const g = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=Tess", "-c", "commit.gpgsign=false", ...a], { cwd: d });
    try {
      g("init", "-q", "-b", "main");
      await writeFile(path.join(d, "f.txt"), "1");
      g("add", "."); g("commit", "-qm", "base");
      expect((await gitStashes(new CodebaseService(d))).stashes).toEqual([]);
      await writeFile(path.join(d, "f.txt"), "2");
      g("stash", "push", "-m", "half done");
      const r = await gitStashes(new CodebaseService(d));
      expect(r.stashes).toHaveLength(1);
      expect(r.stashes[0]).toMatchObject({ ref: "stash@{0}", branch: "main", message: "half done" });
      expect((await gitStashes(new CodebaseService(await mkdtemp(path.join(tmpdir(), "code-nogit-"))))).git).toBe(false);
    } finally {
      await rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});

describe("worktree list", () => {
  it("parses porcelain records", () => {
    const out = ["worktree /repo", "HEAD aaa", "branch refs/heads/main", "", "worktree /wt/feat", "HEAD bbb", "detached", "locked", "", "worktree /wt/bare", "bare", ""].join("\n");
    const list = parseWorktrees(out, "/repo/");
    expect(list).toHaveLength(3);
    expect(list[0]).toMatchObject({ path: "/repo", branch: "main", head: "aaa", current: true });
    expect(list[1]).toMatchObject({ path: "/wt/feat", branch: null, detached: true, locked: true, current: false });
    expect(list[2]).toMatchObject({ path: "/wt/bare", bare: true });
  });

  it("lists the linked worktree read-only and reports no repo", async () => {
    const d = await mkdtemp(path.join(tmpdir(), "code-wt-"));
    const wt = await mkdtemp(path.join(tmpdir(), "code-wt-linked-"));
    const g = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=Tess", "-c", "commit.gpgsign=false", ...a], { cwd: d });
    try {
      g("init", "-q", "-b", "main");
      await writeFile(path.join(d, "f.txt"), "1");
      g("add", "."); g("commit", "-qm", "base");
      await rm(wt, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      g("worktree", "add", "-q", "-b", "side", wt);
      const r = await gitWorktrees(new CodebaseService(d));
      expect(r.git).toBe(true);
      expect(r.worktrees.map((w) => w.branch)).toEqual(["main", "side"]);
      expect(r.worktrees[0]!.current).toBe(true);
      expect((await gitWorktrees(new CodebaseService(await mkdtemp(path.join(tmpdir(), "code-nogit-"))))).git).toBe(false);
    } finally {
      await rm(wt, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      await rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("adds and removes a worktree only inside the confined sibling folder", async () => {
    const d = await mkdtemp(path.join(tmpdir(), "code-wtw-"));
    const parent = `${d}-worktrees`;
    const g = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=Tess", "-c", "commit.gpgsign=false", ...a], { cwd: d });
    try {
      g("init", "-q", "-b", "main");
      await writeFile(path.join(d, "f.txt"), "1");
      g("add", "."); g("commit", "-qm", "base");
      const code = new CodebaseService(d);
      const added = await gitWorktreeAdd(code, { branch: "agent/one" });
      expect(added.path).toBe(path.join(parent, "agent-one"));
      expect((await gitWorktrees(code)).worktrees.map((w) => w.branch)).toEqual(["main", "agent/one"]);
      // Refused: bad branch names, an existing folder, a path that is not a listed worktree, and the main worktree.
      await expect(gitWorktreeAdd(code, { branch: "--force" })).rejects.toThrow(/not valid/);
      await expect(gitWorktreeAdd(code, { branch: "../escape" })).rejects.toThrow(/not valid/);
      await expect(gitWorktreeAdd(code, { branch: "agent/one" })).rejects.toThrow(/already exists/);
      await expect(gitWorktreeRemove(code, path.join(tmpdir(), "not-a-worktree"))).rejects.toThrow(/not a linked worktree/);
      await expect(gitWorktreeRemove(code, d)).rejects.toThrow(/cannot be removed/);
      // Removed cleanly; a second removal is refused because it is no longer listed.
      await gitWorktreeRemove(code, added.path);
      expect((await gitWorktrees(code)).worktrees.map((w) => w.branch)).toEqual(["main"]);
      await expect(gitWorktreeRemove(code, added.path)).rejects.toThrow(/not a linked worktree/);
    } finally {
      await rm(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      await rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});
