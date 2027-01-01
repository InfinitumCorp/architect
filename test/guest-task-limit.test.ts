/** A guest picks their own id, so the paid work they start is limited per address, on both hosts. */
import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Conductor as ConductorEngine } from "../src/conductor.js";
import type { ScoreDraft } from "../src/brain.js";
import { guestTaskLimitFromEnv, startsPaidWork } from "../src/guest-access.js";
import { createConductorServer } from "../src/server.js";
import worker, { Conductor, type Env } from "../src/worker.js";
import { ScriptedBrain } from "./helpers.js";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
}));
vi.mock("@cloudflare/playwright", () => ({ launch: vi.fn() }));

const draft: ScoreDraft = {
  summary: "Look something up",
  permissions: ["http.read"],
  startUrl: null,
  steps: [{ title: "Look", instruction: "look", instruments: [], checkpoint: false }],
  successCriteria: ["found"],
};
const guest = (n: number) => `guest-number-${n}-0123456789`;

let dir: string;
let engine: ConductorEngine;
beforeAll(async () => {
  delete process.env.CONDUCTOR_REQUIRE_SIGNIN;
  dir = await mkdtemp(path.join(tmpdir(), "guest-limit-"));
  engine = new ConductorEngine({ brain: new ScriptedBrain(draft, []), instruments: [], dataDir: path.join(dir, "data") });
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("guest task limit", () => {
  it("counts only the requests that start paid work", () => {
    const paid = (method: string, p: string) => startsPaidWork(method, p.split("/").filter(Boolean));
    for (const p of ["/v1/runs", "/v1/runs/", "/v1/runs/run_a/recover", "/v1/runs/run_a/encore", "/v1/search", "/v1/search/deep", "/v1/conjure"]) {
      expect(paid("POST", p), p).toBe(true);
    }
    for (const p of ["/v1/runs/run_a/cancel", "/v1/runs/run_a/comments", "/v1/approvals/apr_1", "/v1/memory"]) {
      expect(paid("POST", p), p).toBe(false);
    }
    expect(paid("GET", "/v1/runs")).toBe(false);
  });

  it("reads the limit from the environment", () => {
    expect(guestTaskLimitFromEnv(undefined)).toBe(60);
    expect(guestTaskLimitFromEnv("5")).toBe(5);
    expect(guestTaskLimitFromEnv("nonsense")).toBe(60);
    expect(guestTaskLimitFromEnv("off")).toBeUndefined();
    expect(guestTaskLimitFromEnv("0")).toBeUndefined();
  });

  it("on conductor serve, holds across new guest ids and leaves reads and the operator alone", async () => {
    const server: Server = createConductorServer({ conductor: engine, cidOwners: ["owner"], cidVerify: async (t) => (t === "owner-bearer" ? { cid: "owner" } : null), guestTasksPerHour: 2 });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const call = (id: string, body?: unknown, auth?: string) =>
      fetch(`http://127.0.0.1:${port}/v1/runs`, {
        method: body === undefined ? "GET" : "POST",
        headers: { "content-type": "application/json", ...(id ? { "x-conductor-guest": id } : {}), ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    try {
      const body = { goal: "look", composeOnly: true };
      expect((await call(guest(1), body)).status).toBe(202);
      expect((await call(guest(2), body)).status).toBe(202);
      const refused = await call(guest(3), body);
      expect(refused.status).toBe(429);
      expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(60);
      expect((await call(guest(1))).status).toBe(200);
      // Sending no guest id is still a guest; a signed-in owner is not limited.
      expect((await call("", body)).status).toBe(429);
      expect((await call("", body, "owner-bearer")).status).toBe(202);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it("on the hosted Worker, holds per address across new guest ids", async () => {
    const env = { CONDUCTOR_API_TOKEN: "machine-token", CONDUCTOR_RATE_LIMIT_PER_MIN: "off", CONDUCTOR_GUEST_TASKS_PER_HOUR: "2" } as unknown as Env;
    const conductor = new Conductor({} as never, env);
    (conductor as unknown as { conductor: ConductorEngine }).conductor = engine;
    env.CONDUCTOR = { idFromName: () => "main", get: () => conductor } as unknown as Env["CONDUCTOR"];
    Object.assign(crypto.subtle, {
      timingSafeEqual: (a: ArrayBuffer, b: ArrayBuffer) => Buffer.from(a).equals(Buffer.from(b)),
    });
    const post = (who: Record<string, string>, address: string, pathname = "/v1/runs") =>
      worker.fetch(
        new Request(`https://rchtch.app${pathname}`, {
          method: "POST",
          headers: { "cf-connecting-ip": address, ...who },
          body: JSON.stringify({ goal: "look", composeOnly: true }),
        }),
        env,
      );
    const as = (n: number) => ({ "x-conductor-guest": guest(n) });
    try {
      expect((await post(as(1), "203.0.113.1")).status).toBe(202);
      expect((await post(as(2), "203.0.113.1")).status).toBe(202);
      expect((await post(as(3), "203.0.113.1")).status).toBe(429);
      expect((await post(as(4), "203.0.113.1", "/v1/search")).status).toBe(429);
      expect((await post(as(5), "203.0.113.2")).status).toBe(202);
      expect((await post({ authorization: "Bearer machine-token" }, "203.0.113.1")).status).toBe(202);
    } finally {
      delete (crypto.subtle as { timingSafeEqual?: unknown }).timingSafeEqual;
    }
  });
});
