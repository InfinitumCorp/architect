import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CodebaseService } from "../src/code.js";
import { ScriptedBrain, toolUse } from "./helpers.js";

const lines = (chars: number) => "const x = 1;\n".repeat(Math.ceil(chars / 13));

async function setup(content: string, reply = "short\n") {
  const root = await mkdtemp(path.join(os.tmpdir(), "arch-trunc-"));
  await writeFile(path.join(root, "big.ts"), content);
  const brain = new ScriptedBrain({} as never, [() => [toolUse("write_file", { path: "big.ts", content: reply })]]);
  return { root, brain, code: new CodebaseService(root, { brain }) };
}

describe("large files are never rewritten from a partial view", () => {
  it("inline edit refuses a file the model could not see whole", async () => {
    const { code, brain } = await setup(lines(130_000));
    await expect(code.proposeEdit({ path: "big.ts", instruction: "x" })).rejects.toThrow(/larger than/);
    expect(brain.requests).toHaveLength(0);
  });

  it("composer refuses to replace a file it only saw the start of", async () => {
    const { code } = await setup(lines(70_000));
    await expect(code.proposeComposer({ instruction: "x", context: ["big.ts"] })).rejects.toThrow(/larger than/);
  });

  it("composer shows a mid-sized file whole", async () => {
    const { code, brain } = await setup(`${lines(40_000)}// the end\n`);
    await code.proposeComposer({ instruction: "x", context: ["big.ts"] });
    expect(JSON.stringify(brain.requests[0]!.messages)).toContain("// the end");
  });

  it("saving what the editor loaded of an oversized file leaves it intact", async () => {
    const original = lines(500_000);
    const { code, root } = await setup(original);
    const loaded = await code.read("big.ts");
    expect(loaded.truncated).toBe(true);
    await expect(code.write("big.ts", loaded.content)).rejects.toThrow(/larger than/);
    expect(await readFile(path.join(root, "big.ts"), "utf8")).toBe(original);
  });
});
