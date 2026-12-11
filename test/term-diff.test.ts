import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain JavaScript modules outside src/
import { splitDiffBlocks, diffSummary } from "../web/term/term-diff.js";

const PATCH = ["```diff", "--- a/src/a.ts", "+++ b/src/a.ts", "@@ -1 +1 @@", "-old", "+new", "```"].join("\n");

describe("terminal diff blocks", () => {
  it("splits prose and a fenced diff in order", () => {
    const segs = splitDiffBlocks(`Change the constant.\n\n${PATCH}\n\nThen run the tests.`);
    expect(segs.map((s: { type: string }) => s.type)).toEqual(["text", "diff", "text"]);
    expect(segs[1].diff).toContain("+new");
    expect(segs[2].text).toBe("\nThen run the tests.");
  });

  it("treats an unclosed fence as text, so a half-streamed diff gets no buttons", () => {
    const segs = splitDiffBlocks("```diff\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a");
    expect(segs.every((s: { type: string }) => s.type === "text")).toBe(true);
  });

  it("leaves ordinary code fences alone", () => {
    const segs = splitDiffBlocks("```ts\nconst a = 1;\n```");
    expect(segs).toEqual([{ type: "text", text: "```ts\nconst a = 1;\n```" }]);
  });

  it("summarises files and line counts for the card header", () => {
    const sum = diffSummary(PATCH.replace("```diff\n", "").replace("\n```", ""));
    expect(sum.files).toEqual([{ path: "src/a.ts", added: 1, removed: 1 }]);
    expect(sum.added).toBe(1);
    expect(sum.removed).toBe(1);
  });
});
