import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dropIgnored } from "../src/git-diff.js";
import { isIgnored, parseIgnore } from "../src/ignore.js";
import { expandMentions } from "../src/mentions.js";

describe("ignore rules are not bypassed by spelling", () => {
  const rules = parseIgnore("secrets/key.txt\n.env");
  it.each(["src/../secrets/key.txt", "secrets//key.txt", "./secrets/key.txt", "secrets\\key.txt"])("%s", (p) => {
    expect(isIgnored(rules, p)).toBe(true);
  });
  it.runIf(process.platform === "win32")("matches any letter case and trailing dots on Windows", () => {
    expect(isIgnored(rules, ".ENV")).toBe(true);
    expect(isIgnored(rules, ".env.")).toBe(true);
  });
});

describe("diff sections that cannot be attributed to a file are removed", () => {
  const keep = "diff --git a/open.ts b/open.ts\n+fine\n";
  const never = () => false;
  it("drops quoted headers", () => {
    expect(dropIgnored(`diff --git "a/x\\ty" "b/x\\ty"\n+hidden\n${keep}`, never)).toBe(keep);
  });
  it("checks every reading of a header whose name contains ' b/'", () => {
    const tricky = "diff --git a/secret b/x b/secret b/x\n+hidden\n";
    expect(dropIgnored(`${tricky}${keep}`, (p) => p === "secret b/x")).toBe(keep);
    expect(dropIgnored(`${tricky}${keep}`, never)).toBe(`${tricky}${keep}`);
  });
  it("checks combined (merge conflict) diffs by path", () => {
    expect(dropIgnored(`${keep}diff --cc .env\n+hidden\n`, (p) => p === ".env")).toBe(keep);
  });
});

describe("@git leaves ignored files out", () => {
  let repo = "";
  let project = "";
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
  beforeAll(async () => {
    repo = await mkdtemp(path.join(tmpdir(), "arch-ign-"));
    project = path.join(repo, "sub");
    await mkdir(path.join(project, "private"), { recursive: true });
    await writeFile(path.join(project, ".architectignore"), "/private\nсекрет.env\n");
    await writeFile(path.join(project, "open.txt"), "one\n");
    await writeFile(path.join(project, "private", "k.txt"), "one\n");
    await writeFile(path.join(project, "секрет.env"), "one\n");
    git("init", "-q");
    git("config", "diff.noprefix", "true");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "base");
    await writeFile(path.join(project, "open.txt"), "visible-change\n");
    await writeFile(path.join(project, "private", "k.txt"), "hidden-change-a\n");
    await writeFile(path.join(project, "секрет.env"), "hidden-change-b\n");
  });
  afterAll(async () => rm(repo, { recursive: true, force: true }));

  it("with a project in a subfolder, a non-ASCII name and diff.noprefix set", async () => {
    const out = await expandMentions("review @git", project);
    expect(out).toContain("visible-change");
    expect(out).not.toContain("hidden-change");
  });
});

describe("ignore rules follow gitignore where it keeps files hidden", () => {
  const ig = (rules: string, p: string) => isIgnored(parseIgnore(rules), p);
  it("matches names with line breaks", () => {
    expect(ig(".env", "a\nb/.env")).toBe(true);
    expect(ig("secrets", "secrets/a\u2028b.txt")).toBe(true);
  });
  it("understands character classes", () => {
    expect(ig("secret[0-9].txt", "secret1.txt")).toBe(true);
    expect(ig("secret[0-9].txt", "secretx.txt")).toBe(false);
    expect(ig("a[!b]c", "axc")).toBe(true);
  });
  it("never re-includes a file inside an ignored folder", () => {
    expect(ig("dir/\n!dir/keep.txt", "dir/keep.txt")).toBe(true);
    expect(ig("*.secret\n!public", "public/a.secret")).toBe(true);
    expect(ig("*\n!*/\n!*.ts", "src/a.ts")).toBe(false);
    expect(ig("*\n!*/\n!*.ts", "src/a.js")).toBe(true);
  });
});
