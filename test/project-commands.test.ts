import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expandCommand, listCommands, readCommand } from "../src/project-commands.js";

describe("project slash commands", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "cmds-"));
    await mkdir(path.join(dir, ".architect", "commands"), { recursive: true });
    await mkdir(path.join(dir, ".cursor", "commands"), { recursive: true });
    await writeFile(path.join(dir, ".architect", "commands", "release.md"), "---\nx: 1\n---\n# Cut release $ARGUMENTS\nTag it.");
    await writeFile(path.join(dir, ".cursor", "commands", "release.md"), "SHADOWED");
    await writeFile(path.join(dir, ".cursor", "commands", "review.md"), "Review the diff.");
    await writeFile(path.join(dir, ".cursor", "commands", "plan.md"), "built-in must not be shadowed");
    await writeFile(path.join(dir, ".cursor", "commands", "notes.txt"), "not markdown");
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("lists .architect first, skips reserved and non-markdown", async () => {
    const list = await listCommands(dir);
    expect(list.map((c) => c.name)).toEqual(["release", "review"]);
    expect(list[0]).toMatchObject({ path: ".architect/commands/release.md", description: "Cut release $ARGUMENTS" });
  });

  it("reads a body without frontmatter, never a reserved one", async () => {
    expect(await readCommand(dir, "release")).toBe("# Cut release $ARGUMENTS\nTag it.");
    expect(await readCommand(dir, "plan")).toBeUndefined();
    expect(await readCommand(dir, "missing")).toBeUndefined();
  });

  it("expands $ARGUMENTS or appends the rest", () => {
    expect(expandCommand("/release 1.4.0", "release", "Cut $ARGUMENTS now")).toBe("Cut 1.4.0 now");
    expect(expandCommand("/review src/a.ts", "review", "Review the diff.")).toBe("Review the diff.\n\nsrc/a.ts");
    expect(expandCommand("/review", "review", "Review the diff.")).toBe("Review the diff.");
    expect(expandCommand("hello /review", "review", "x")).toBe("hello /review");
  });
});
