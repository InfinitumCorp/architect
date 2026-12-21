import { describe, it, expect } from "vitest";
import { lineDiff } from "../src/instruments/diff.js";

describe("lineDiff", () => {
  it("reports identical text as context only, with no -/+ lines", () => {
    const out = lineDiff("a\nb", "a\nb", "f").split("\n");
    expect(out.slice(3)).toEqual([" a", " b"]);
    expect(out.some((l, i) => i >= 3 && /^[-+]/.test(l))).toBe(false);
  });

  it("renders a pure insertion with surrounding context", () => {
    expect(lineDiff("a\nb\nc", "a\nb\nX\nc", "f")).toBe("--- a/f\n+++ b/f\n@@ -1 +1 @@\n a\n b\n+X\n c");
  });

  it("renders a pure deletion", () => {
    expect(lineDiff("a\nb\nc", "a\nc", "f")).toBe("--- a/f\n+++ b/f\n@@ -1 +1 @@\n a\n-b\n c");
  });

  it("handles repeated lines where prefix and suffix overlap", () => {
    expect(lineDiff("a\na\na", "a\na", "f")).toBe("--- a/f\n+++ b/f\n@@ -1 +1 @@\n a\n a\n-a");
  });

  it("treats creation from empty text as a replacement of the empty line", () => {
    expect(lineDiff("", "x\ny", "n.txt")).toBe("--- a/n.txt\n+++ b/n.txt\n@@ -1 +1 @@\n-\n+x\n+y");
  });

  it("limits context to the requested number of lines and moves the hunk start", () => {
    const before = "1\n2\n3\n4\n5\n6\n7";
    const after = "1\n2\n3\n4\nFIVE\n6\n7";
    expect(lineDiff(before, after, "f", 1)).toBe("--- a/f\n+++ b/f\n@@ -4 +4 @@\n 4\n-5\n+FIVE\n 6");
    expect(lineDiff(before, after, "f", 0)).toBe("--- a/f\n+++ b/f\n@@ -5 +5 @@\n-5\n+FIVE");
  });
});
