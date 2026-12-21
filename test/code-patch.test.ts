import { describe, expect, it } from "vitest";
import { applyHunks, applyPatch, parsePatch, patchPaths } from "../src/code-patch.js";

const DIFF = [
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -2,3 +2,3 @@",
  " const x = 1;",
  "-const y = 2;",
  "+const y = 3;",
  " export {};",
  "",
].join("\n");

describe("unified patch (terminal inline diffs)", () => {
  it("parses file paths, stripping a/ and b/", () => {
    expect(patchPaths(DIFF)).toEqual(["src/a.ts"]);
    expect(parsePatch(DIFF)[0].creates).toBe(false);
  });

  it("applies a hunk where its context matches", () => {
    const before = "// top\nconst x = 1;\nconst y = 2;\nexport {};\n";
    const after = applyPatch(DIFF, new Map([["src/a.ts", before]]));
    expect(after).toEqual([{ path: "src/a.ts", before, after: "// top\nconst x = 1;\nconst y = 3;\nexport {};\n" }]);
  });

  it("refuses a hunk whose context does not match the file", () => {
    const before = "const x = 1;\nconst y = 9;\nexport {};\n";
    expect(() => applyPatch(DIFF, new Map([["src/a.ts", before]]))).toThrow(/does not match/);
  });

  it("refuses a patch for a file that does not exist", () => {
    expect(() => applyPatch(DIFF, new Map([["src/a.ts", null]]))).toThrow(/does not exist/);
  });

  it("creates a new file from /dev/null", () => {
    const diff = ["--- /dev/null", "+++ b/notes/new.md", "@@ -0,0 +1,2 @@", "+# Notes", "+ok", ""].join("\n");
    const [f] = applyPatch(diff, new Map([["notes/new.md", null]]));
    expect(f.before).toBeNull();
    expect(f.after).toBe("# Notes\nok\n");
  });

  it("refuses to create a file that already exists", () => {
    const diff = ["--- /dev/null", "+++ b/a.md", "@@ -0,0 +1 @@", "+x", ""].join("\n");
    expect(() => applyPatch(diff, new Map([["a.md", "old"]]))).toThrow(/already exists/);
  });

  it("refuses an inline deletion of a whole file", () => {
    const diff = ["--- a/gone.ts", "+++ /dev/null", "@@ -1 +0,0 @@", "-x", ""].join("\n");
    expect(() => parsePatch(diff)).toThrow(/not supported/);
  });

  it("applies several hunks in order and keeps the rest of the file", () => {
    const src = ["a", "b", "c", "d", "e", "f"];
    const hunks = parsePatch(
      ["--- a/x", "+++ b/x", "@@ -1,2 +1,2 @@", "-a", "+A", " b", "@@ -5,2 +5,3 @@", " e", "-f", "+F", "+G", ""].join("\n"),
    )[0].hunks;
    expect(applyHunks(src.join("\n"), hunks)).toBe(["A", "b", "c", "d", "e", "F", "G"].join("\n"));
  });

  it("rejects input with no file headers", () => {
    expect(() => parsePatch("just some prose")).toThrow(/no file headers/);
  });
});

describe("unified patch edge cases", () => {
  it("treats a removed line starting with '-- ' as content, not a file header", () => {
    const diff = ["--- a/q.sql", "+++ b/q.sql", "@@ -1,2 +1,2 @@", "--- old comment", "+-- new comment", " select 1;", ""].join("\n");
    const [f] = applyPatch(diff, new Map([["q.sql", "-- old comment\nselect 1;"]]));
    expect(f.after).toBe("-- new comment\nselect 1;");
  });

  it("parses multiple files in one patch", () => {
    const diff = ["--- a/a", "+++ b/a", "@@ -1 +1 @@", "-1", "+2", "--- a/b", "+++ b/b", "@@ -1 +1 @@", "-x", "+y", ""].join("\n");
    expect(patchPaths(diff)).toEqual(["a", "b"]);
  });

  it("refuses a patch that lists the same file twice", () => {
    const twice = DIFF + DIFF;
    const before = "// top\nconst x = 1;\nconst y = 2;\nexport {};\n";
    expect(() => applyPatch(twice, new Map([["src/a.ts", before]]))).toThrow(/more than once/);
  });

  it("picks the repeated-text match nearest the stated line", () => {
    const d = ["--- a/r.ts", "+++ b/r.ts", "@@ -4,1 +4,1 @@", "-x", "+y", ""].join("\n");
    const before = "x\nk\nk\nx\nk\nx";
    expect(applyPatch(d, new Map([["r.ts", before]]))[0].after).toBe("x\nk\nk\ny\nk\nx");
  });
});

it("refuses hunks that are out of order instead of matching them further down", () => {
  const d = "--- a/f\n+++ b/f\n@@ -1,2 +1,3 @@\n a\n+x\n b\n@@ -1,1 +1,1 @@\n-a\n+z\n";
  expect(() => applyPatch(d, new Map([["f", "a\nb\na"]]))).toThrow(/out of order/);
});

it("applies a patch to a CRLF file and keeps its line endings", () => {
  const d = "--- a/w.txt\n+++ b/w.txt\n@@ -1,2 +1,2 @@\n a\n-b\n+B\n";
  expect(applyPatch(d, new Map([["w.txt", "a\r\nb\r\nc\r\n"]]))[0].after).toBe("a\r\nB\r\nc\r\n");
});

it("refuses a truncated hunk whose lines fall short of its header counts", () => {
  const d = "--- a/t\n+++ b/t\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n";
  expect(() => applyPatch(d, new Map([["t", "a\nb\nc"]]))).toThrow(/header counts/);
});

it("still accepts a final blank context line trimmed from the end of the diff", () => {
  const d = "--- a/t\n+++ b/t\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n\n";
  expect(applyPatch(d, new Map([["t", "a\nb\n\nz"]]))[0].after).toBe("a\nB\n\nz");
});

it("ignores the '\\ No newline at end of file' marker instead of treating it as content", () => {
  const d = "--- a/n\n+++ b/n\n@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+B\n\\ No newline at end of file\n";
  expect(applyPatch(d, new Map([["n", "a\nb"]]))[0].after).toBe("a\nB");
});

it("ends a created file with a newline unless the diff marks it as missing", () => {
  const mk = (extra: string) => `--- /dev/null\n+++ b/n\n@@ -0,0 +1,2 @@\n+a\n+b\n${extra}`;
  expect(applyPatch(mk(""), new Map([["n", null]]))[0].after).toBe("a\nb\n");
  expect(applyPatch(mk("\\ No newline at end of file\n"), new Map([["n", null]]))[0].after).toBe("a\nb");
});

it("keeps or changes the final newline of an existing file as the diff's markers say", () => {
  const run = (o: string, d: string) => applyPatch(d, new Map([["f", o]]))[0].after;
  const head = "--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@\n a\n-b\n";
  const nl = "\\ No newline at end of file\n";
  expect(run("a\nb", `${head}${nl}+c\n${nl}`)).toBe("a\nc");
  expect(run("a\nb", `${head}${nl}+c\n`)).toBe("a\nc\n");
  expect(run("a\nb\n", `${head}+c\n${nl}`)).toBe("a\nc");
  expect(run("a\nb\n", `${head}+c\n`)).toBe("a\nc\n");
});

describe("pure insertion hunks", () => {
  const diff = (start: number) => `--- a/f.txt\n+++ b/f.txt\n@@ -${start},0 +${start + 1},1 @@\n+x\n`;
  it("inserts after its stated line", () => {
    expect(applyHunks("a\nb\n", parsePatch(diff(1))[0].hunks)).toBe("a\nx\nb\n");
  });
  it("inserts at the very top for a '-0,0' range", () => {
    const d = "--- a/f\n+++ b/f\n@@ -0,0 +1,2 @@\n+x\n+y\n";
    expect(applyPatch(d, new Map([["f", "a\nb\n"]]))[0].after).toBe("x\ny\na\nb\n");
  });
  it("keeps a missing final newline when the hunk does not touch the end marker", () => {
    const d = "--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n";
    expect(applyPatch(d, new Map([["f", "a\nb"]]))[0].after).toBe("a\nc");
  });
  it("refuses an insertion past the end of the file", () => {
    expect(() => applyHunks("a\nb\n", parsePatch(diff(9))[0].hunks)).toThrow(/does not match/);
  });
});

describe("CRLF and whole-content removal", () => {
  const head = "--- a/f.txt\n+++ b/f.txt\n";
  it("keeps CRLF endings on a CRLF file that has no final newline", () => {
    const d = `${head}@@ -1,2 +1,2 @@\n a\n-b\n+c\n\\ No newline at end of file\n`;
    expect(applyHunks("a\r\nb", parsePatch(d)[0].hunks)).toBe("a\r\nc");
  });
  it("lets a hunk remove every line of a file", () => {
    expect(applyHunks("a\n", parsePatch(`${head}@@ -1,1 +0,0 @@\n-a\n`)[0].hunks)).toBe("");
  });
  it("refuses a change to an empty file when the hunk expects content", () => {
    expect(() => applyHunks("", parsePatch(`${head}@@ -1 +1 @@\n-a\n+b\n`)[0].hunks)).toThrow(/does not match/);
  });
});

describe("blank separator lines", () => {
  it("does not treat a blank line between files as context of the previous hunk", () => {
    const d = "--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-a\n+b\n\n--- a/c.txt\n+++ b/c.txt\n@@ -1 +1 @@\n-c\n+d\n";
    expect(parsePatch(d).map((f) => f.path)).toEqual(["a.txt", "c.txt"]);
  });
  it("still reads a blank line inside an incomplete hunk as blank context", () => {
    const d = "--- a/a.txt\n+++ b/a.txt\n@@ -1,3 +1,3 @@\n a\n\n-c\n+d\n";
    expect(applyHunks("a\n\nc\n", parsePatch(d)[0].hunks)).toBe("a\n\nd\n");
  });
});

describe("duplicate paths", () => {
  it("refuses the same file spelled two ways", () => {
    const one = "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-x\n+y\n";
    const two = "--- a/./src/a.ts\n+++ b/./src/a.ts\n@@ -1 +1 @@\n-x\n+z\n";
    expect(() => applyPatch(one + two, new Map([["src/a.ts", "x\n"], ["./src/a.ts", "x\n"]]))).toThrow(/more than once/);
  });
});

describe("duplicate paths (dot-dot and backslash spellings)", () => {
  const entry = (p: string, to: string) => `--- a/${p}\n+++ b/${p}\n@@ -1 +1 @@\n-x\n+${to}\n`;
  it("refuses dir/../a.ts after a.ts", () => {
    const cur = new Map([["a.ts", "x\n"], ["dir/../a.ts", "x\n"]]);
    expect(() => applyPatch(entry("a.ts", "y") + entry("dir/../a.ts", "z"), cur)).toThrow(/more than once/);
  });
  it("refuses a backslash spelling of the same file", () => {
    const cur = new Map([["src/a.ts", "x\n"], ["src\\a.ts", "x\n"]]);
    expect(() => applyPatch(entry("src/a.ts", "y") + entry("src\\a.ts", "z"), cur)).toThrow(/more than once/);
  });
});

describe("git-quoted paths", () => {
  it("unquotes octal-escaped UTF-8 and escaped quotes in headers", () => {
    const d = ['--- "a/caf\\303\\251 \\"x\\".txt"', '+++ "b/caf\\303\\251 \\"x\\".txt"', "@@ -1 +1 @@", "-a", "+b", ""].join("\n");
    expect(patchPaths(d)).toEqual(['café "x".txt']);
  });

  it("unquotes backslash, tab and newline escapes and keeps a non-escape backslash literal", () => {
    const d = ['--- "a/d\\\\e\\tf\\ng\\q"', '+++ "b/d\\\\e\\tf\\ng\\q"', "@@ -1 +1 @@", "-a", "+b", ""].join("\n");
    expect(patchPaths(d)).toEqual(["d\\e\tf\ng\\q"]);
  });
});

describe("hunk edge cases", () => {
  const apply = (orig: string, d: string) => applyHunks(orig, parsePatch(d)[0].hunks);
  it("inserts after the stated line for a zero-length old range", () => {
    expect(apply("a\nb\n", "--- a/f\n+++ b/f\n@@ -1,0 +2 @@\n+X\n")).toBe("a\nX\nb\n");
  });
  it("keeps CRLF and honours a no-newline marker on both sides", () => {
    const d = "--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+c\n\\ No newline at end of file\n";
    expect(apply("a\r\nb", d)).toBe("a\r\nc");
  });
  it("adds a final newline when only the old side lacked one", () => {
    const d = "--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+b\n";
    expect(apply("a\nb", d)).toBe("a\nb\n");
  });
  it("appends lines after an unterminated last line and terminates the file", () => {
    const d = "--- a/f\n+++ b/f\n@@ -1,2 +1,3 @@\n a\n-b\n\\ No newline at end of file\n+b\n+c\n";
    expect(apply("a\nb", d)).toBe("a\nb\nc\n");
  });
  it("strips the final newline when only the new side lacks one", () => {
    const d = "--- a/f\n+++ b/f\n@@ -1 +1 @@\n-a\n+a\n\\ No newline at end of file\n";
    expect(apply("a\n", d)).toBe("a");
  });
  it("keeps the final newline when a no-newline marker sits on a hunk that stops short of the end", () => {
    const d = "--- a/f\n+++ b/f\n@@ -1 +1,2 @@\n a\n+z\n\\ No newline at end of file\n";
    expect(apply("a\nb\n", d)).toBe("a\nz\nb\n");
  });
  it("empties a file when every line is removed", () => {
    expect(apply("a\n", "--- a/f\n+++ b/f\n@@ -1 +0,0 @@\n-a\n")).toBe("");
  });
});

describe("git-style preambles and headers", () => {
  it("ignores diff --git/index lines and tab-separated timestamps in headers", () => {
    const d = [
      "diff --git a/f b/f",
      "index 111..222 100644",
      "--- a/f\t2026-01-01 00:00:00",
      "+++ b/f\t2026-01-02 00:00:00",
      "@@ -1 +1 @@",
      "-a",
      "+b",
      "",
    ].join("\n");
    expect(patchPaths(d)).toEqual(["f"]);
    expect(applyPatch(d, new Map([["f", "a\n"]]))[0].after).toBe("b\n");
  });
  it("applies a second file after a git preamble between files", () => {
    const d = "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-1\n+2\ndiff --git a/y b/y\nindex 1..2 100644\n--- a/y\n+++ b/y\n@@ -1 +1 @@\n-3\n+4\n";
    const out = applyPatch(d, new Map([["x", "1\n"], ["y", "3\n"]]));
    expect(out.map((f) => f.after)).toEqual(["2\n", "4\n"]);
  });
});

describe("hunk header counts", () => {
  it("refuses a hunk with more lines than its header claims", () => {
    const d = ["--- a/t", "+++ b/t", "@@ -1,1 +1,1 @@", "-a", "-b", "+c", ""].join("\n");
    expect(() => applyPatch(d, new Map([["t", "a\nb\n"]]))).toThrow(/header counts/);
  });

  it("refuses a patch whose new-side count is short even when the old side fits", () => {
    const d = ["--- a/t", "+++ b/t", "@@ -1,2 +1,2 @@", "-a", "-b", "+c", ""].join("\n");
    expect(() => applyPatch(d, new Map([["t", "a\nb\n"]]))).toThrow(/header counts/);
  });
});

describe("mixed line endings", () => {
  const d = ["--- a/t", "+++ b/t", "@@ -1,3 +1,3 @@", " a", "-b", "+B", " c", ""].join("\n");

  it("refuses a hunk whose context lines carry a stray CR in a mixed-ending file", () => {
    expect(() => applyPatch(d, new Map([["t", "a\r\nb\nc\r\n"]]))).toThrow(/does not match/);
  });

  it("edits a mixed-ending file untouched elsewhere when the hunk's lines are LF", () => {
    const out = applyPatch(d, new Map([["t", "a\nb\nc\nd\r\n"]]));
    expect(out[0].after).toBe("a\nB\nc\nd\r\n");
  });
});

describe("trailing content preservation", () => {
  it("keeps trailing blank lines after an edit that ends before them", () => {
    const d = ["--- a/t", "+++ b/t", "@@ -1,2 +1,2 @@", " a", "-b", "+c", ""].join("\n");
    expect(applyPatch(d, new Map([["t", "a\nb\n\n\n"]]))[0].after).toBe("a\nc\n\n\n");
  });

  it("deleting the last line of a file with no final newline leaves the rest as it was", () => {
    const d = ["--- a/t", "+++ b/t", "@@ -1,3 +1,2 @@", " a", "-b", " c", "\\ No newline at end of file", ""].join("\n");
    expect(applyPatch(d, new Map([["t", "a\nb\nc"]]))[0].after).toBe("a\nc");
  });
});

describe("file creation and adjacent hunks", () => {
  it("creates a file without a final newline when the diff says so", () => {
    const d = ["--- /dev/null", "+++ b/t", "@@ -0,0 +1,2 @@", "+a", "+b", "\\ No newline at end of file", ""].join("\n");
    expect(applyPatch(d, new Map([["t", null]]))[0].after).toBe("a\nb");
  });

  it("keeps an added blank line inside a created file", () => {
    const d = ["--- /dev/null", "+++ b/t", "@@ -0,0 +1,3 @@", "+a", "+", "+b", ""].join("\n");
    expect(applyPatch(d, new Map([["t", null]]))[0].after).toBe("a\n\nb\n");
  });

  it("appends after the last line of a newline-terminated file", () => {
    const d = ["--- a/t", "+++ b/t", "@@ -2,1 +2,2 @@", " b", "+c", ""].join("\n");
    expect(applyPatch(d, new Map([["t", "a\nb\n"]]))[0].after).toBe("a\nb\nc\n");
  });

  it("adds a final newline plus a line when the old last line had none", () => {
    const d = ["--- a/t", "+++ b/t", "@@ -1,1 +1,2 @@", "-a", "\\ No newline at end of file", "+a", "+b", ""].join("\n");
    expect(applyPatch(d, new Map([["t", "a"]]))[0].after).toBe("a\nb\n");
  });

  it("applies back-to-back hunks that touch consecutive lines", () => {
    const d = ["--- a/t", "+++ b/t", "@@ -1,1 +1,1 @@", "-a", "+A", "@@ -2,1 +2,1 @@", "-b", "+B", ""].join("\n");
    expect(applyPatch(d, new Map([["t", "a\nb\n"]]))[0].after).toBe("A\nB\n");
  });

  it("refuses a hunk header that appears before any file header", () => {
    expect(() => parsePatch("@@ -1 +1 @@\n-a\n+b\n")).toThrow();
  });

  it("refuses a hunk that was meant for a file whose header lacks a hunk", () => {
    expect(() => parsePatch("--- a/t\n+++ b/t\n")).toThrow(/no file headers/);
  });

  it("reads a count-less hunk header as a single line on each side", () => {
    const d = ["--- a/t", "+++ b/t", "@@ -2 +2 @@", "-b", "+B", ""].join("\n");
    expect(applyPatch(d, new Map([["t", "a\nb\nc\n"]]))[0].after).toBe("a\nB\nc\n");
  });
});

describe("ambiguous lines and repeated text", () => {
  it("treats a removed line starting with '-- ' as content, not a file header", () => {
    const d = ["--- a/q.sql", "+++ b/q.sql", "@@ -1,2 +1,2 @@", " select 1;", "--- old comment", "+-- new comment", ""].join("\n");
    expect(applyPatch(d, new Map([["q.sql", "select 1;\n-- old comment\n"]]))[0].after).toBe("select 1;\n-- new comment\n");
  });

  it("picks the repeated block nearest the stated line", () => {
    const d = ["--- a/t", "+++ b/t", "@@ -4,1 +4,1 @@", "-x", "+y", ""].join("\n");
    expect(applyPatch(d, new Map([["t", "x\nx\nx\nx\nx\n"]]))[0].after).toBe("x\nx\nx\ny\nx\n");
  });

  it("refuses an insertion anchored past the end of the file", () => {
    const d = ["--- a/t", "+++ b/t", "@@ -5,0 +6 @@", "+z", ""].join("\n");
    expect(() => applyPatch(d, new Map([["t", "a\nb\n"]]))).toThrow(/does not match/);
  });
});

describe("empty existing files", () => {
  it("fills an existing empty file from a -0,0 insertion hunk", () => {
    const d = ["--- a/e.txt", "+++ b/e.txt", "@@ -0,0 +1,2 @@", "+one", "+two", ""].join("\n");
    expect(applyPatch(d, new Map([["e.txt", ""]]))[0].after).toBe("one\ntwo\n");
  });

  it("refuses a creating diff when the file exists but is empty", () => {
    const d = ["--- /dev/null", "+++ b/e.txt", "@@ -0,0 +1 @@", "+one", ""].join("\n");
    expect(() => applyPatch(d, new Map([["e.txt", ""]]))).toThrow(/already exists/);
  });
});

describe("mixed hunk kinds", () => {
  it("applies a replacement hunk followed by a pure insertion hunk", () => {
    const d = ["--- a/m.txt", "+++ b/m.txt", "@@ -1 +1 @@", "-a", "+A", "@@ -3,0 +4 @@", "+X", ""].join("\n");
    expect(applyPatch(d, new Map([["m.txt", "a\nb\nc\nd\n"]]))[0].after).toBe("A\nb\nc\nX\nd\n");
  });
});

describe("deletion hunks", () => {
  it("removes trailing lines and keeps the final newline", () => {
    const d = ["--- a/t", "+++ b/t", "@@ -2,2 +1,0 @@", "-b", "-c", ""].join("\n");
    expect(applyPatch(d, new Map([["t", "a\nb\nc\n"]]))[0].after).toBe("a\n");
  });

  it("removes every line, leaving an empty file", () => {
    const d = ["--- a/t", "+++ b/t", "@@ -1,3 +0,0 @@", "-a", "-b", "-c", ""].join("\n");
    expect(applyPatch(d, new Map([["t", "a\nb\nc\n"]]))[0].after).toBe("");
  });

  it("adds a final newline when replacing an unterminated last line with a terminated one", () => {
    const d = ["--- a/t", "+++ b/t", "@@ -3 +3 @@", "-c", "\\ No newline at end of file", "+C", ""].join("\n");
    expect(applyPatch(d, new Map([["t", "a\nb\nc"]]))[0].after).toBe("a\nb\nC\n");
  });
});
