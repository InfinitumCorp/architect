import { describe, expect, it } from "vitest";
import { SCALVS_AGENTS, scalvsAgent, scalvsCatalogue, scalvsGoal } from "../src/scalvs.js";
import { PERMISSIONS } from "../src/types.js";

describe("scalvs catalogue", () => {
  it("has the six unique agents", () => {
    expect(SCALVS_AGENTS.map((a) => a.id)).toEqual(["researcher", "writer", "coder", "sales", "operator", "support"]);
    expect(new Set(SCALVS_AGENTS.map((a) => a.id)).size).toBe(SCALVS_AGENTS.length);
  });

  it("only requests known permissions and always pairs write/shell with read", () => {
    for (const a of SCALVS_AGENTS) {
      expect(a.permissions.length).toBeGreaterThan(0);
      for (const p of a.permissions) expect(PERMISSIONS).toContain(p);
      if (a.permissions.includes("workspace.write") || a.permissions.includes("shell")) {
        expect(a.permissions).toContain("workspace.read");
      }
    }
  });

  it("looks agents up by id", () => {
    expect(scalvsAgent("coder")?.name).toBe("Coder");
    expect(scalvsAgent("nope")).toBeUndefined();
  });

  it("builds the goal as instructions then a trimmed task", () => {
    const a = scalvsAgent("writer")!;
    expect(scalvsGoal(a, "  draft a memo \n")).toBe(`${a.instructions}\n\nTask: draft a memo`);
  });

  it("hides raw instructions in the public catalogue", () => {
    const cat = scalvsCatalogue();
    expect(cat).toHaveLength(SCALVS_AGENTS.length);
    for (const c of cat) expect("instructions" in c).toBe(false);
  });
});
