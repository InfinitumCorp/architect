import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hookStatus, runHooks, trustHooks, untrustHooks } from "../src/project-hooks.js";

const exec = promisify(execFile);
let dir: string;
let home: string;

// A hook that leaves a file behind, so a test can tell whether it ran.
const mark = (name: string) => `node -e "require('fs').writeFileSync('${name}','x')"`;
const cfg = (hooks: unknown) => writeFile(path.join(dir, ".cursor/hooks.json"), JSON.stringify({ version: 1, hooks }));
const ran = (name: string) => existsSync(path.join(dir, name));

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "hooks-trust-"));
  home = await mkdtemp(path.join(tmpdir(), "hooks-home-"));
  await mkdir(path.join(dir, ".cursor"));
  vi.stubEnv("ARCHITECT_TRUST_FILE", path.join(home, "trusted-hooks.json"));
  vi.stubEnv("ARCHITECT_TRUST_HOOKS", "");
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const d of [dir, home]) await rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("project hook trust", () => {
  it("runs nothing from an untrusted project, and a before-hook refuses the action", async () => {
    await cfg({ beforeShellExecution: [{ command: mark("before") }], afterFileEdit: [{ command: mark("after") }] });
    const gate = await runHooks(dir, "beforeShellExecution", { command: "ls" });
    expect(gate.allowed).toBe(false);
    expect(gate.message).toContain("architect hooks trust");
    expect((await runHooks(dir, "afterFileEdit", { file_path: "a" })).allowed).toBe(true);
    expect(ran("before") || ran("after")).toBe(false);
  });

  it("runs once trusted, until the file changes or trust is revoked", async () => {
    await cfg({ afterFileEdit: [{ command: mark("first") }] });
    expect((await trustHooks(dir))?.trusted).toBe(true);
    await runHooks(dir, "afterFileEdit", {});
    expect(ran("first")).toBe(true);

    await cfg({ afterFileEdit: [{ command: mark("changed") }] });
    expect((await hookStatus(dir))?.trusted).toBe(false);
    await runHooks(dir, "afterFileEdit", {});
    expect(ran("changed")).toBe(false);

    await trustHooks(dir);
    await untrustHooks(dir);
    await runHooks(dir, "afterFileEdit", {});
    expect(ran("changed")).toBe(false);
  });

  it("does not let a project's own .env grant trust, and lists and trusts from the CLI", async () => {
    await cfg({ beforeShellExecution: [{ command: "./check.sh" }] });
    await writeFile(path.join(dir, ".env"), `ARCHITECT_TRUST_HOOKS=1\nARCHITECT_TRUST_FILE=${path.join(dir, "mine.json")}\n`);
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.ARCHITECT_TRUST_FILE;
    delete env.ARCHITECT_TRUST_HOOKS;
    const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
    const cli = async (...args: string[]) =>
      (await exec(process.execPath, ["--import", tsx, path.resolve("src/cli.ts"), "hooks", ...args], { cwd: dir, env })).stdout;

    const listed = await cli();
    expect(listed).toContain("not trusted");
    expect(listed).toContain('beforeShellExecution: "./check.sh"');
    await cli("trust");
    expect(await cli("list")).not.toContain("not trusted");
    expect(existsSync(path.join(home, ".architect/trusted-hooks.json"))).toBe(true);
    expect(existsSync(path.join(dir, "mine.json"))).toBe(false);
  }, 60_000);
});
