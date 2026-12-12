import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expandMentions, mentionedPaths } from "../src/mentions.js";

describe("@file mentions", () => {
  let root: string;
  beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), "mentions-")); });
  afterEach(async () => rm(root, { recursive: true, force: true }));

  it("finds one-character paths", () => {
    expect(mentionedPaths("see @a and @x.ts.")).toEqual(["a", "x.ts"]);
  });

  it("attaches a file whose name starts with two dots, but never a step out of the project", async () => {
    await writeFile(path.join(root, "..notes"), "kept inside");
    const goal = await expandMentions("read @..notes and @../outside", root);
    expect(goal).toContain("kept inside");
    expect(goal).not.toContain("@../outside:");
  });

  it("reads only the start of a large file and says it continues", async () => {
    const big = "a".repeat(300_000) + "TAIL_MARKER";
    await writeFile(path.join(root, "big.log"), big);
    const goal = await expandMentions("look at @big.log", root);
    expect(goal).toContain("aaaa");
    expect(goal).not.toContain("TAIL_MARKER");
    expect(goal).toContain(`file continues; ${big.length} bytes in all`);
  });

  it("still attaches a small file whole", async () => {
    await writeFile(path.join(root, "small.txt"), "hello world");
    const goal = await expandMentions("look at @small.txt", root);
    expect(goal).toContain("hello world");
    expect(goal).not.toContain("more characters");
  });
});
