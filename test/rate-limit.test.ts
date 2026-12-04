import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Architect } from "../src/architect.js";
import { FixedWindowRateLimiter, apiRateLimitFromEnv } from "../src/rate-limit.js";
import { createArchitectServer } from "../src/server.js";
import { ScriptedBrain } from "./helpers.js";

// These tests cover the sign-in gate, which is opt-in now (signing in is optional by default).
process.env.ARCHITECT_REQUIRE_SIGNIN = "1";

describe("FixedWindowRateLimiter", () => {
  it("allows the limit per window, then refuses with a retry time", () => {
    let t = 0;
    const l = new FixedWindowRateLimiter({ limit: 2, windowMs: 60_000, now: () => t });
    expect(l.hit("a")).toEqual({ allowed: true, remaining: 1, retryAfterSec: 60 });
    expect(l.hit("a").allowed).toBe(true);
    const refused = l.hit("a");
    expect(refused).toMatchObject({ allowed: false, remaining: 0 });
    expect(refused.retryAfterSec).toBe(60);
    t = 30_000;
    expect(l.hit("a")).toMatchObject({ allowed: false, retryAfterSec: 30 });
  });

  it("opens a fresh window after it ends and keeps keys apart", () => {
    let t = 0;
    const l = new FixedWindowRateLimiter({ limit: 1, windowMs: 1000, now: () => t });
    expect(l.hit("a").allowed).toBe(true);
    expect(l.hit("b").allowed).toBe(true);
    expect(l.hit("a").allowed).toBe(false);
    t = 1000;
    expect(l.hit("a").allowed).toBe(true);
  });

  it("bounds the number of tracked keys", () => {
    let t = 0;
    const l = new FixedWindowRateLimiter({ limit: 5, windowMs: 1000, maxKeys: 3, now: () => t });
    for (let i = 0; i < 10; i += 1) l.hit(`k${i}`);
    expect(l.size).toBeLessThanOrEqual(3);
    t = 5000;
    for (let i = 0; i < 10; i += 1) l.hit(`n${i}`);
    expect(l.size).toBeLessThanOrEqual(3);
  });

  it("rejects a non-positive limit", () => {
    expect(() => new FixedWindowRateLimiter({ limit: 0 })).toThrow();
    expect(() => new FixedWindowRateLimiter({ limit: 1.5 })).toThrow();
  });
});

describe("apiRateLimitFromEnv", () => {
  it("defaults to 600 a minute, accepts a positive integer, and turns off for off or 0", () => {
    expect(apiRateLimitFromEnv(undefined)).toBe(600);
    expect(apiRateLimitFromEnv("120")).toBe(120);
    expect(apiRateLimitFromEnv("nonsense")).toBe(600);
    expect(apiRateLimitFromEnv("off")).toBeUndefined();
    expect(apiRateLimitFromEnv("0")).toBeUndefined();
  });
});

describe("/v1 rate limit on the server", () => {
  let dir: string;
  let server: Server;
  let base: string;

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "architect-rate-"));
    const architect = new Architect({ brain: new ScriptedBrain({} as never, []), instruments: [], dataDir: path.join(dir, "data") });
    server = createArchitectServer({ architect, token: "t", apiRateLimitPerMin: 3 });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("answers 429 with Retry-After once a caller passes its limit, and /healthz stays open", async () => {
    const auth = { authorization: "Bearer t" };
    const statuses: number[] = [];
    for (let i = 0; i < 3; i += 1) statuses.push((await fetch(`${base}/v1/models`, { headers: auth })).status);
    expect(statuses).toEqual([200, 200, 200]);
    const refused = await fetch(`${base}/v1/models`, { headers: auth });
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
  });

  it("does not count requests that fail authentication", async () => {
    const r = await fetch(`${base}/v1/models`);
    expect(r.status).toBe(401);
  });
});

describe("/api/labyrinth rate limit on the server", () => {
  let dir: string;
  let server: Server;
  let base: string;

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "architect-lbrnth-rate-"));
    const architect = new Architect({ brain: new ScriptedBrain({} as never, []), instruments: [], dataDir: path.join(dir, "data") });
    server = createArchitectServer({ architect, token: "t", apiRateLimitPerMin: 2 });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("answers 429 to bearer callers past the limit, and does not count bearer-less requests", async () => {
    const auth = { authorization: "Bearer session-token", "content-type": "application/json" };
    // No Labyrinth endpoint is configured here, so bearer requests answer 503 until the limit is passed.
    const first = await Promise.all([0, 1].map(() => fetch(`${base}/api/labyrinth`, { method: "POST", headers: auth, body: "{}" })));
    expect(first.map((r) => r.status)).toEqual([503, 503]);
    const refused = await fetch(`${base}/api/labyrinth`, { method: "POST", headers: auth, body: "{}" });
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    // Bearer-less requests are answered before the limiter counts them.
    const anon = await fetch(`${base}/api/labyrinth`, { method: "POST", body: "{}" });
    expect(anon.status).toBe(503);
  });
});
