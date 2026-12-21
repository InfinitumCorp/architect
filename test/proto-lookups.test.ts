import { describe, expect, it } from "vitest";
import { htmlToText } from "../src/mentions.js";
import { DEFAULT_POLICY, evaluateCommand } from "../src/sandbox/execpolicy.js";

describe("inherited Object.prototype names are not table hits", () => {
  it("leaves unknown entities such as &constructor; untouched", () => {
    expect(htmlToText("<p>a &constructor; b &amp; c &__proto__;</p>")).toBe("a &constructor; b & c &__proto__;");
  });
  it("evaluates proto-named commands without throwing", () => {
    for (const cmd of ["constructor", "toString x", "__proto__ run", "hasOwnProperty -a"]) {
      expect(() => evaluateCommand(cmd, DEFAULT_POLICY, "linux")).not.toThrow();
    }
  });
});
