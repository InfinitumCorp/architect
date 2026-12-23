import { describe, expect, it } from "vitest";
import { modeFromCommand } from "../src/chat.js";

describe("modeFromCommand", () => {
  it("maps mode commands case-insensitively", () => {
    expect(modeFromCommand("/plan")).toBe("plan");
    expect(modeFromCommand("/AUTO")).toBe("auto");
    expect(modeFromCommand("/rehearse")).toBe("rehearse");
  });
  it("rejects non-commands and unknown names", () => {
    expect(modeFromCommand("plan")).toBeUndefined();
    expect(modeFromCommand("/nope")).toBeUndefined();
  });
  it("rejects inherited Object.prototype names", () => {
    for (const c of ["/constructor", "/__proto__", "/hasOwnProperty", "/toString"]) expect(modeFromCommand(c)).toBeUndefined();
  });
});
