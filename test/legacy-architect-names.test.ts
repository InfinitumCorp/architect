/** After the rebrand from Architect to Conductor, legacy ARCHITECT_* settings and project files still work. */
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { withLegacyEnv } from "../src/legacy-env.js";
import { loadFolderEnv } from "../src/folder-env.js";
import { readProjectMemory } from "../src/project-memory.js";
import { IGNORE_FILES } from "../src/ignore.js";

const dirs: string[] = [];
async function tmp(): Promise<string> {
  const d = await mkdtemp(path.join(tmpdir(), "legacy-names-"));
  dirs.push(d);
  return d;
}
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

describe("legacy ARCHITECT_* environment names", () => {
  it("reads ARCHITECT_* when CONDUCTOR_* is unset, and prefers CONDUCTOR_* when both are set", () => {
    const env = withLegacyEnv<Record<string, string | undefined>>({ ARCHITECT_API_TOKEN: "old", ARCHITECT_SANDBOX: "required", CONDUCTOR_SANDBOX: "off" });
    expect(env.CONDUCTOR_API_TOKEN).toBe("old");
    expect(env.CONDUCTOR_SANDBOX).toBe("off");
    expect(env.CONDUCTOR_NOT_SET).toBeUndefined();
    expect("CONDUCTOR_API_TOKEN" in env).toBe(true);
  });

  it("sees later changes to the underlying environment", () => {
    const raw: Record<string, string | undefined> = {};
    const env = withLegacyEnv(raw);
    raw.ARCHITECT_BRAIN = "gemini";
    expect(env.CONDUCTOR_BRAIN).toBe("gemini");
    raw.CONDUCTOR_BRAIN = "anthropic";
    expect(env.CONDUCTOR_BRAIN).toBe("anthropic");
  });

  it("loads legacy ARCHITECT_* keys from a folder .env under their CONDUCTOR_* names", async () => {
    const dir = await tmp();
    await writeFile(path.join(dir, ".env"), "ARCHITECT_MODEL=legacy-model\nARCHITECT_EFFORT=low\nCONDUCTOR_EFFORT=high\n");
    const env: NodeJS.ProcessEnv = {};
    expect(loadFolderEnv(dir, env)).toEqual([]);
    expect(env.CONDUCTOR_MODEL).toBe("legacy-model");
    expect(env.CONDUCTOR_EFFORT).toBe("high");
  });
});

describe("legacy Architect project files", () => {
  it("reads ARCHITECT.md when a folder has no CONDUCTOR.md, and CONDUCTOR.md first otherwise", async () => {
    const dir = await tmp();
    await mkdir(path.join(dir, "src"));
    await writeFile(path.join(dir, "ARCHITECT.md"), "legacy root memory");
    await writeFile(path.join(dir, "src", "CONDUCTOR.md"), "new nested memory");
    await writeFile(path.join(dir, "src", "ARCHITECT.md"), "shadowed nested memory");
    const got = await readProjectMemory(dir, ["src/a.ts"]);
    expect(got.map((s) => [s.path, s.text])).toEqual([["ARCHITECT.md", "legacy root memory"], ["src/CONDUCTOR.md", "new nested memory"]]);
  });

  it("still honours .architectignore", () => {
    expect(IGNORE_FILES).toContain(".architectignore");
    expect(IGNORE_FILES[0]).toBe(".conductorignore");
  });
});
