import { describe, expect, it } from "vitest";
// The terminal view's pure logic lives in web/ as plain ES modules; the browser loads the same files.
// @ts-expect-error -- plain JavaScript module outside src/
import { parseInput, completeSlash, completeFile, activeMention, InputHistory, SLASH_COMMANDS } from "../web/term/term-input.js";

describe("terminal input parsing", () => {
  it("treats blank lines as empty", () => {
    expect(parseInput("   ")).toEqual({ kind: "empty" });
    expect(parseInput("!   ")).toEqual({ kind: "empty" });
  });

  it("parses slash commands with arguments and flags unknown names", () => {
    expect(parseInput("/model gpt-5.6")).toEqual({ kind: "slash", name: "model", args: "gpt-5.6", known: true });
    expect(parseInput("/CLEAR")).toEqual({ kind: "slash", name: "clear", args: "", known: true });
    expect(parseInput("/nope x").known).toBe(false);
  });

  it("parses !shell passthrough", () => {
    expect(parseInput("!git status")).toEqual({ kind: "shell", command: "git status" });
  });

  it("collects @file mentions once, without trailing punctuation", () => {
    const p = parseInput("fix @src/app.ts and @src/app.ts, then @README.md.");
    expect(p).toMatchObject({ kind: "text", files: ["src/app.ts", "README.md"] });
  });

  it("does not treat an email address as a mention", () => {
    expect(parseInput("mail a@b.com")).toMatchObject({ kind: "text", files: [] });
  });
});

describe("completion", () => {
  it("completes slash commands by prefix", () => {
    expect(completeSlash("/per").map((c) => c.name)).toEqual(["permissions"]);
    expect(completeSlash("/").length).toBe(SLASH_COMMANDS.length);
  });

  it("completes files with prefix matches before substring matches, capped", () => {
    const files = ["web/index.html", "src/index.ts", "docs/index-notes.md", "a/b/c.ts"];
    expect(completeFile("index", files)).toEqual(["web/index.html", "src/index.ts", "docs/index-notes.md"]);
    expect(completeFile("docs", files)).toEqual(["docs/index-notes.md"]);
    expect(completeFile("index", files, 1)).toHaveLength(1);
    expect(completeFile("zzz", files)).toEqual([]);
  });

  it("finds the @mention being typed at the end of the line", () => {
    expect(activeMention("look at @src/ap")).toBe("src/ap");
    expect(activeMention("look at @src/ap now")).toBeNull();
    expect(activeMention("plain")).toBeNull();
  });
});

describe("input history", () => {
  it("walks back and forth and restores the draft", () => {
    const h = new InputHistory();
    h.push("one");
    h.push("two");
    expect(h.up("dra")).toBe("two");
    expect(h.up("two")).toBe("one");
    expect(h.up("one")).toBe("one");
    expect(h.down()).toBe("two");
    expect(h.down()).toBe("dra");
  });

  it("skips blanks and consecutive duplicates, and caps its size", () => {
    const h = new InputHistory(2);
    h.push("");
    h.push("a");
    h.push("a");
    h.push("b");
    h.push("c");
    expect(h.items).toEqual(["b", "c"]);
  });

  it("returns the current text when there is no history", () => {
    expect(new InputHistory().up("typing")).toBe("typing");
  });
});
