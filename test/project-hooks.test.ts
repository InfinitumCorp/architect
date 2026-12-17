import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadHooks, runHooks } from "../src/project-hooks.js";

let dir: string;
// These tests cover what a trusted hook does; trust itself is in project-hooks-trust.test.ts.
beforeAll(async () => { process.env.ARCHITECT_TRUST_HOOKS = "1"; dir = await mkdtemp(path.join(tmpdir(), "hooks-")); await mkdir(path.join(dir, ".architect")); });
afterAll(() => { delete process.env.ARCHITECT_TRUST_HOOKS; });
afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const cfg = (hooks: unknown) => writeFile(path.join(dir, ".architect/hooks.json"), JSON.stringify({ version: 1, hooks }));

describe("project hooks", () => {
  it("allows when nothing is configured", async () => {
    expect((await runHooks(dir, "beforeShellExecution", { command: "ls" })).allowed).toBe(true);
  });
  it("lists configured commands and ignores junk", async () => {
    await cfg({ afterFileEdit: [{ command: "echo hi" }, { nope: 1 }, "x"] });
    expect(await loadHooks(dir, "afterFileEdit")).toEqual(["echo hi"]);
  });
  it("denies on exit code 2", async () => {
    await cfg({ beforeShellExecution: [{ command: 'node -e "process.exit(2)"' }] });
    expect((await runHooks(dir, "beforeShellExecution", { command: "rm x" })).allowed).toBe(false);
  });
  it("denies with a JSON message", async () => {
    await cfg({ beforeShellExecution: [{ command: `node -e "console.log(JSON.stringify({permission:'deny',message:'no rm'}))"` }] });
    expect(await runHooks(dir, "beforeShellExecution", { command: "rm x" })).toEqual({ allowed: false, message: "no rm" });
  });
  it("after-hooks never block", async () => {
    await cfg({ afterFileEdit: [{ command: 'node -e "process.exit(2)"' }] });
    expect((await runHooks(dir, "afterFileEdit", { file_path: "a" })).allowed).toBe(true);
  });
});
