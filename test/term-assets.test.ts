import { readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Architect } from "../src/architect.js";
import { createArchitectServer } from "../src/server.js";
import { ScriptedBrain } from "./helpers.js";

let dir: string;
let server: Server;
let base: string;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "architect-term-"));
  const brain = new ScriptedBrain({ summary: "", permissions: [], startUrl: null, steps: [{ title: "t", instruction: "i", instruments: [], checkpoint: false }], successCriteria: ["x"] } as never, []);
  const architect = new Architect({ brain, instruments: [], dataDir: path.join(dir, "data") });
  server = createArchitectServer({ architect, token: "secret" });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("terminal view assets", () => {
  // Every file in web/term must be served, or the module graph breaks and the whole view stays blank.
  const termFiles = readdirSync(new URL("../web/term/", import.meta.url)).filter((f) => f.endsWith(".js"));
  it.each(termFiles)("serves %s as JavaScript", async (f) => {
    const r = await fetch(`${base}/term/${f}`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("javascript");
    expect((await r.text()).length).toBeGreaterThan(20);
  });

  it("refuses the chat endpoint without a token", async () => {
    const r = await fetch(`${base}/v1/code/chat`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
    expect([401, 403, 404]).toContain(r.status);
  });
});
