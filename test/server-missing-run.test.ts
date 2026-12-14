/** Unknown and malformed run ids: a plain 404 or 400, never a 500 or a server folder path. */
import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Architect } from "../src/architect.js";
import { InputError, NotFoundError } from "../src/policy.js";
import { createArchitectServer } from "../src/server.js";
import { RunStore } from "../src/store.js";
import { DurableRunStore } from "../src/stores/durable.js";
import { SupabaseRunStore } from "../src/stores/supabase.js";
import { ScriptedBrain } from "./helpers.js";

let dir: string, server: Server, port: number;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "server-missing-run-"));
  const architect = new Architect({ brain: new ScriptedBrain({} as never, []), instruments: [], dataDir: dir });
  server = createArchitectServer({ architect, cidOwners: ["owner"], cidVerify: async () => null });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as { port: number }).port;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const call = async (p: string, body?: unknown) => {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", "x-architect-guest": "alice-0123456789abcdef" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, text: await res.text() };
};

describe("unknown run ids", () => {
  it("answers 404 without naming a folder on the server", async () => {
    for (const res of [
      await call("/v1/runs/run_nope"),
      await call("/v1/runs/run_nope/events"),
      await call("/v1/runs/run_nope/cancel", {}),
      await call("/v1/runs", { goal: "g", followUp: "run_nope" }),
    ]) {
      expect(res.status).toBe(404);
      expect(res.text).toContain("run run_nope not found");
      expect(res.text).not.toContain(path.basename(dir));
    }
  });

  it("answers 400 for a malformed follow-up id", async () => {
    expect((await call("/v1/runs", { goal: "g", followUp: "bad id" })).status).toBe(400);
  });

  it("is reported the same way by every run store", async () => {
    const stores = [
      new RunStore(dir),
      new DurableRunStore({ get: async () => undefined } as never),
      new SupabaseRunStore({ url: "http://x", serviceKey: "k", call: async () => null }),
    ];
    for (const store of stores) {
      await expect(store.load("run_nope")).rejects.toBeInstanceOf(NotFoundError);
      await expect(store.load("bad id")).rejects.toBeInstanceOf(InputError);
    }
  });
});
