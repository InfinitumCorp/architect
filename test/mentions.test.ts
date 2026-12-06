import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { expandMentions, findFiles, mentionedPaths, MENTION_MARK } from "../src/mentions.js";

describe("mentions", () => {
  it("parses @paths", () => {
    expect(mentionedPaths("fix @src/a.ts and @./b.md, not me@x.com")).toEqual(["src/a.ts", "b.md"]);
  });

  it("finds files and expands mentions without escaping the root", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arch-men-"));
    const outside = await mkdtemp(path.join(tmpdir(), "arch-out-"));
    try {
      await mkdir(path.join(root, "src"));
      await mkdir(path.join(root, "node_modules"));
      await writeFile(path.join(root, "src", "a.ts"), "hello");
      await writeFile(path.join(root, "node_modules", "x.js"), "no");
      await writeFile(path.join(outside, "secret.txt"), "TOPSECRET");
      expect(await findFiles(root, "a.ts")).toEqual(["src/a.ts"]);
      const out = await expandMentions("see @src/a.ts @../secret.txt", root);
      expect(out).toContain(MENTION_MARK);
      expect(out).toContain("hello");
      let linked = true;
      await symlink(path.join(outside, "secret.txt"), path.join(root, "link.txt")).catch(() => (linked = false));
      if (linked) expect(await expandMentions("@link.txt", root)).not.toContain("TOPSECRET");
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});
