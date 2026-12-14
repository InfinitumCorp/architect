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
import { createArchitectServer } from "../src/server.js";
import { ScriptedBrain } from "./helpers.js";

// A permission limit a person puts on a run is either applied or refused, never silently dropped.

const run = promisify(execFile);
let dir: string;
let server: Server;
let base: string;
let architect: Architect;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "permit-"));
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
  architect = new Architect({ brain, instruments: [new WorkspaceInstrument(path.join(dir, "ws"))], dataDir: path.join(dir, "data") });
  const library = new ScoreLibrary(path.join(dir, "scores"));
  await library.save("tidy", await architect.compose("tidy"));
  server = createArchitectServer({ architect, library, token: "secret" });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
  server.close();
  await architect.dispose();
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const post = async (route: string, body: unknown) => {
  const res = await fetch(`${base}${route}`, {
    method: "POST",
    headers: { authorization: "Bearer secret", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as { error?: string; id?: string; score?: { permissions: string[] } } };
};

describe("permission limits", () => {
  it.each([
    ["a bare string", "workspace.read"],
    ["a misspelled name", ["workspace.raed"]],
  ])("refuses %s without creating a run", async (_label, permissions) => {
    const before = (await architect.store.list()).length;
    for (const route of ["/v1/runs", "/v1/scores/tidy/play"]) {
      const res = await post(route, { goal: "tidy", composeOnly: true, permissions });
      expect(res.status, route).toBe(400);
      expect(res.body.error).toMatch(/permissions/);
    }
    expect(await architect.store.list()).toHaveLength(before);
  });

  it("narrows a saved plan played over the API, and its encore", async () => {
    const played = await post("/v1/scores/tidy/play", { permissions: ["workspace.read"] });
    expect(played.status).toBe(202);
    expect(played.body.score!.permissions).toEqual(["workspace.read"]);
    const source = await architect.compose("tidy");
    const full = await architect.prepare(source);
    const encored = await post(`/v1/runs/${full.id}/encore`, { permissions: ["shell"] });
    expect(encored.status).toBe(202);
    expect(encored.body.score!.permissions).toEqual(["shell"]);
  });

  it("keeps a plan's own permissions when no limit is given, and never widens them", async () => {
    const score = { ...(await architect.compose("tidy")), permissions: ["workspace.read" as const] };
    expect((await architect.prepare(score)).score.permissions).toEqual(["workspace.read"]);
    expect((await architect.prepare(score, { permissions: ["shell", "workspace.read"] })).score.permissions).toEqual(["workspace.read"]);
  });

  it.each([
    ["a misspelled --permit", ["run", "tidy", "-p", "workspace.raed"], /unknown permissions: workspace\.raed/],
    ["--permit on a command that would ignore it", ["recover", "run_abc", "-p", "shell"], /--permit applies to/],
  ])("the CLI refuses %s", async (_label, args, message) => {
    const cli = path.resolve("src/cli.ts");
    const tsx = import.meta.resolve("tsx");
    await expect(run(process.execPath, ["--import", tsx, cli, ...args], { cwd: dir })).rejects.toMatchObject({
      stderr: expect.stringMatching(message),
    });
  });
});
