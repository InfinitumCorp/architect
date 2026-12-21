import { describe, expect, it } from "vitest";
import { fuzzyScore, symbolsIn } from "../src/code-symbols.js";

const names = (p: string, t: string) => symbolsIn(p, t).map((s) => `${s.kind}:${s.name}@${s.line}`);

describe("symbolsIn edges", () => {
  it("handles CRLF line endings and reports 1-based lines", () => {
    expect(names("a.ts", "export function a() {}\r\n\r\nexport class B {}\r\n")).toEqual(["function:a@1", "class:B@3"]);
  });
  it("skips lines over 400 chars", () => {
    expect(symbolsIn("a.ts", `function f(${"x,".repeat(250)}) {}`)).toEqual([]);
  });
  it("matches extensions case-insensitively and ignores unknown ones", () => {
    expect(names("A.TS", "function f() {}")).toEqual(["function:f@1"]);
    expect(symbolsIn("Makefile", "function f() {}")).toEqual([]);
  });
  it("classifies TS declaration forms", () => {
    const t = [
      "export default async function* gen() {}",
      "export abstract class Base {}",
      "export const enum Mode { A }",
      "export type Box<T> = { v: T };",
      "const arrow = async (x: number) => x;",
      "export const LIMIT = 5;",
    ].join("\n");
    expect(names("a.ts", t)).toEqual(["function:gen@1", "class:Base@2", "enum:Mode@3", "type:Box@4", "function:arrow@5", "const:LIMIT@6"]);
  });
  it("finds python async defs and nested methods, and ruby predicate names", () => {
    expect(names("a.py", "class A:\n    async def run(self):\n        pass\n")).toEqual(["class:A@1", "function:run@2"]);
    expect(names("a.rb", "def self.ok?\nend\n")).toEqual(["function:ok?@1"]);
  });
  it("finds rust and go kinds", () => {
    expect(names("a.rs", "pub(crate) async fn go() {}\npub trait T {}\nenum E {}")).toEqual(["function:go@1", "interface:T@2", "enum:E@3"]);
    expect(names("a.go", "type S struct {}\ntype I interface {}")).toEqual(["struct:S@1", "interface:I@2"]);
  });
  it("returns nothing for empty text", () => {
    expect(symbolsIn("a.ts", "")).toEqual([]);
  });
});

describe("fuzzyScore edges", () => {
  it("is case-insensitive and treats empty query as a match", () => {
    expect(fuzzyScore("Order", "ORDER")).toBe(1000);
    expect(fuzzyScore("anything", "")).toBe(1);
  });
  it("requires every query char in order", () => {
    expect(fuzzyScore("abc", "cba")).toBe(0);
    expect(fuzzyScore("abc", "abcd")).toBe(0);
  });
  it("ranks earlier substring hits higher", () => {
    expect(fuzzyScore("xxorder", "order")).toBeLessThan(fuzzyScore("xorder", "order"));
  });
  it("always scores a subsequence match at least 1", () => {
    expect(fuzzyScore("a" + "b".repeat(1000) + "c", "ac")).toBeGreaterThanOrEqual(1);
  });
});
