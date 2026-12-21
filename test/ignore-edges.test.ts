import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { aiIgnored, isIgnored, parseIgnore } from "../src/ignore.js";

describe("ignore pattern edges", () => {
  it("handles CRLF, comments, blanks, and a lone slash", () => {
    const rules = parseIgnore("# c\r\n\r\n  \r\n/\r\n*.key\r\n");
    expect(rules).toHaveLength(1);
    expect(isIgnored(rules, "a/b.key")).toBe(true);
    expect(isIgnored(rules, "a/b.keys")).toBe(false);
  });

  it("anchors patterns with an inner slash but not bare names", () => {
    const rules = parseIgnore("build/out.txt\nsecret.txt");
    expect(isIgnored(rules, "build/out.txt")).toBe(true);
    expect(isIgnored(rules, "x/build/out.txt")).toBe(false);
    expect(isIgnored(rules, "x/y/secret.txt")).toBe(true);
  });

  it("? and * never cross a slash, ** does", () => {
    const rules = parseIgnore("/a?c\n/x/*/z\n/m/**/n");
    expect(isIgnored(rules, "abc")).toBe(true);
    expect(isIgnored(rules, "a/c")).toBe(false);
    expect(isIgnored(rules, "x/q/z")).toBe(true);
    expect(isIgnored(rules, "x/q/r/z")).toBe(false);
    expect(isIgnored(rules, "m/n")).toBe(true);
    expect(isIgnored(rules, "m/p/q/n")).toBe(true);
  });

  it("escapes regex metacharacters and lets the last matching rule win", () => {
    const rules = parseIgnore("a+b(1).txt\n*.log\n!keep.log\nkeep.log");
    expect(isIgnored(rules, "a+b(1).txt")).toBe(true);
    expect(isIgnored(rules, "aab(1).txt")).toBe(false);
    expect(isIgnored(rules, "keep.log")).toBe(true);
    expect(isIgnored(parseIgnore("*.log\n!keep.log"), "keep.log")).toBe(false);
  });

  it("ignores a path under an ignored folder and normalizes dot segments", () => {
    const rules = parseIgnore("secrets/");
    expect(isIgnored(rules, "secrets/deep/a.txt")).toBe(true);
    expect(isIgnored(rules, "src/../secrets/a.txt")).toBe(true);
    expect(isIgnored(rules, "secrets")).toBe(false);
    expect(isIgnored(rules, "secrets", true)).toBe(true);
    expect(isIgnored(rules, "")).toBe(false);
  });

  it("skips over-long patterns", () => {
    expect(parseIgnore("a".repeat(501))).toHaveLength(0);
  });

  it("reads both ignore files for a project", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ign-"));
    try {
      await writeFile(path.join(root, ".architectignore"), "one.txt\n");
      await writeFile(path.join(root, ".cursorignore"), "two.txt\n");
      const ignored = await aiIgnored(root);
      expect(ignored("one.txt")).toBe(true);
      expect(ignored("two.txt")).toBe(true);
      expect(ignored("three.txt")).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
