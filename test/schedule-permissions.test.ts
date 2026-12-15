import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Architect } from "../src/architect.js";
import { WorkspaceInstrument } from "../src/instruments/workspace.js";
import { ScoreLibrary } from "../src/library.js";
import { Scheduler, ScheduleStore } from "../src/schedules.js";
import { createArchitectServer } from "../src/server.js";
import { ScriptedBrain } from "./helpers.js";

// A schedule runs unattended, so a permission limit put on it has to be kept and applied.

const run = promisify(execFile);
let dir: string;
let server: Server;
let base: string;
let architect: Architect;
let library: ScoreLibrary;
let schedules: ScheduleStore;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "schedule-permit-"));
  const brain = new ScriptedBrain(
    {
      summary: "Tidy",
      permissions: ["workspace.write", "workspace.read", "shell"],
      startUrl: null,
      steps: [{ title: "Tidy", instruction: "tidy", instruments: ["workspace"], checkpoint: false }],
      successCriteria: ["tidy"],
    },
    [],
  );
  architect = new Architect({ brain, instruments: [new WorkspaceInstrument(path.join(dir, "ws"))], dataDir: path.join(dir, ".architect") });
  library = new ScoreLibrary(path.join(dir, ".architect", "scores"));
  await library.save("tidy", await architect.compose("tidy"));
  schedules = new ScheduleStore(path.join(dir, ".architect"));
  server = createArchitectServer({ architect, library, schedules, token: "secret" });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
  server.close();
  await architect.dispose();
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const post = (body: unknown) =>
  fetch(`${base}/v1/schedules`, {
    method: "POST",
    headers: { authorization: "Bearer secret", "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** Start the named schedule now and give the permissions its run got. */
async function firedPermissions(name: string): Promise<string[]> {
  const only = (await schedules.list()).filter((s) => s.name === name);
  await schedules.saveAll(only);
  const [id] = await new Scheduler(architect, library, schedules, () => {}, () => {}).tick();
  return (await architect.store.load(id!)).score.permissions;
}

describe("schedule permission limits", () => {
  it("keeps a limit saved over the API and applies it to the runs", async () => {
    expect((await post({ name: "limited", score: "tidy", everyMinutes: 5, permissions: ["workspace.read"] })).status).toBe(201);
    expect((await schedules.list()).find((s) => s.name === "limited")?.permissions).toEqual(["workspace.read"]);
    expect(await firedPermissions("limited")).toEqual(["workspace.read"]);
  });

  it("allows nothing for an empty limit", async () => {
    expect((await post({ name: "nothing", score: "tidy", everyMinutes: 5, permissions: [] })).status).toBe(201);
    expect(await firedPermissions("nothing")).toEqual([]);
  });

  it.each([
    ["a bare string", "workspace.read"],
    ["a misspelled name", ["workspace.raed"]],
  ])("refuses %s and saves nothing", async (_label, permissions) => {
    const res = await post({ name: "bad", score: "tidy", everyMinutes: 5, permissions });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/permissions/);
    expect((await schedules.list()).some((s) => s.name === "bad")).toBe(false);
  });

  it("takes --permit on schedule add", async () => {
    const cli = path.resolve("src/cli.ts");
    const tsx = import.meta.resolve("tsx");
    const args = ["schedule", "add", "from-cli", "--score", "tidy", "--every", "5", "-p", "shell"];
    await run(process.execPath, ["--import", tsx, cli, ...args], { cwd: dir });
    const { stdout } = await run(process.execPath, ["--import", tsx, cli, "schedule", "list"], { cwd: dir });
    expect(stdout).toMatch(/from-cli .*only: shell/);
    expect((await schedules.list()).find((s) => s.name === "from-cli")?.permissions).toEqual(["shell"]);
  }, 30000);
});
