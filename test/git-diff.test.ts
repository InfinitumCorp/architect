import { describe, expect, it } from "vitest";
import { diffArgs, dropIgnored } from "../src/git-diff.js";

const sec = (a: string, b = a) => `diff --git a/${a} b/${b}\n--- a/${a}\n+++ b/${b}\n@@ -1 +1 @@\n-x\n+y\n`;
const ign = (rel: string) => rel.startsWith("secret/") || rel === ".env";

describe("diffArgs", () => {
  it("puts --no-pager and config before diff and extra args last", () => {
    const a = diffArgs("HEAD", "--", "f");
    expect(a[0]).toBe("--no-pager");
    expect(a.indexOf("diff")).toBeGreaterThan(a.indexOf("core.quotepath=false"));
    expect(a.slice(-3)).toEqual(["HEAD", "--", "f"]);
    expect(a).toContain("--relative");
  });
});

describe("dropIgnored", () => {
  it("keeps everything when nothing is ignored", () => {
    const d = sec("a.ts") + sec("b.ts");
    expect(dropIgnored(d, () => false)).toBe(d);
  });
  it("drops ignored sections and keeps the rest", () => {
    expect(dropIgnored(sec("a.ts") + sec("secret/k.txt") + sec("c.ts"), ign)).toBe(sec("a.ts") + sec("c.ts"));
  });
  it("drops a rename when either side is ignored", () => {
    expect(dropIgnored(sec("ok.ts", "secret/ok.ts"), ign)).toBe("");
    expect(dropIgnored(sec("secret/x", "ok.ts"), ign)).toBe("");
  });
  it("drops sections with unreadable quoted headers", () => {
    const q = `diff --git "a/we\\tird" "b/we\\tird"\n+x\n`;
    expect(dropIgnored(sec("a.ts") + q, () => false)).toBe(sec("a.ts"));
  });
  it("handles combined diffs", () => {
    const c = (f: string) => `diff --cc ${f}\n@@@ -1 -1 +1 @@@\n`;
    expect(dropIgnored(c(".env") + c("ok.ts"), ign)).toBe(c("ok.ts"));
    expect(dropIgnored(`diff --cc "q"\n`, () => false)).toBe("");
  });
  it("keeps preamble text before the first section", () => {
    expect(dropIgnored("preamble\n" + sec("secret/a"), ign)).toBe("preamble\n");
  });
  it("tolerates CRLF headers", () => {
    const d = `diff --git a/.env b/.env\r\n+x\n`;
    expect(dropIgnored(d, ign)).toBe("");
  });
});
