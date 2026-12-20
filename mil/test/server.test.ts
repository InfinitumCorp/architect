import type { Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { createMilServer } from "../src/server.js";
import type { OdinClient } from "../src/odin.js";
import { mil, planBody, step } from "./helpers.js";

const TOKEN = "mil-test-token-1";
let server: Server | undefined;
afterEach(async () => {
  if (!server) return;
  const closing = server;
  server = undefined;
  await new Promise((resolve) => closing.close(resolve));
});

async function listen(odin?: OdinClient): Promise<string> {
  server = createMilServer({ mil: mil(), token: TOKEN, odin });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return `http://127.0.0.1:${address.port}`;
}

function call(base: string, path: string, init: RequestInit = {}, token = TOKEN) {
  return fetch(`${base}${path}`, {
    ...init,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...init.headers,
    },
  });
}

describe("HTTP API", () => {
  it("answers health without a token and refuses everything else", async () => {
    const base = await listen();
    expect(await (await fetch(`${base}/v1/health`)).json()).toEqual({ ok: true, edition: "architect-mil" });
    expect((await call(base, "/v1/plans", {}, "")).status).toBe(401);
    expect((await call(base, "/v1/plans", {}, "short")).status).toBe(401);
  });

  it("requires a commander decision before an order is visible", async () => {
    const base = await listen();
    const accepted = await call(base, "/v1/plans", { method: "POST", body: JSON.stringify(planBody()) });
    expect(accepted.status).toBe(200);
    const decomposed = await call(base, "/v1/plans/plan.example.1/decompose", {
      method: "POST",
      body: JSON.stringify({
        commanderId: "cdr.example",
        authority: "auth.decompose",
        statement: "Break the approved plan into tasks.",
      }),
    });
    expect(decomposed.status).toBe(200);
    const id = "plan.example.1::line.aircraft";
    expect((await call(base, "/v1/orders")).status).toBe(200);
    expect(await (await call(base, "/v1/orders")).json()).toEqual({ orders: [] });
    const skipped = await call(base, `/v1/tasks/${encodeURIComponent(id)}/decide`, {
      method: "POST",
      body: JSON.stringify(step("released", 3)),
    });
    expect(skipped.status).toBe(400);
    for (const [n, to] of [
      [1, "pending_approval"],
      [2, "approved"],
      [3, "released"],
    ] as const) {
      const res = await call(base, `/v1/tasks/${encodeURIComponent(id)}/decide`, {
        method: "POST",
        body: JSON.stringify(step(to, n)),
      });
      expect(res.status, to).toBe(200);
    }
    const orders = (await (await call(base, "/v1/odin/orders")).json()) as { orders: Array<{ id: string }> };
    expect(orders.orders.map((order) => order.id)).toEqual([id]);
    const audit = (await (await call(base, "/v1/audit")).json()) as { ok: boolean; length: number };
    expect(audit.ok).toBe(true);
    expect(audit.length).toBeGreaterThan(3);
  });

  it("accepts an ODIN envelope and does not let a report change the phase", async () => {
    const base = await listen();
    const envelope = { odin: "decide", version: 1, plan: planBody({ id: "plan.odin.1" }) };
    expect((await call(base, "/v1/odin/plans", { method: "POST", body: JSON.stringify(envelope) })).status).toBe(200);
    await call(base, "/v1/plans/plan.odin.1/decompose", {
      method: "POST",
      body: JSON.stringify({
        commanderId: "cdr.example",
        authority: "auth.decompose",
        statement: "Break the approved plan into tasks.",
      }),
    });
    const id = "plan.odin.1::line.system";
    for (const [n, to] of [
      [1, "pending_approval"],
      [2, "approved"],
      [3, "released"],
    ] as const) {
      expect(
        (await call(base, `/v1/tasks/${encodeURIComponent(id)}/decide`, { method: "POST", body: JSON.stringify(step(to, n)) })).status,
      ).toBe(200);
    }
    const report = await call(base, "/v1/odin/reports", {
      method: "POST",
      body: JSON.stringify({ taskId: id, status: "Relay is up." }),
    });
    expect(report.status).toBe(200);
    const task = (await (await call(base, `/v1/tasks/${encodeURIComponent(id)}`)).json()) as { phase: string; odin?: { lastStatus?: string } };
    expect(task.phase).toBe("released");
    expect(task.odin?.lastStatus).toBe("Relay is up.");
  });

  it("refuses a push when ODIN is not configured", async () => {
    const base = await listen();
    const res = await call(base, "/v1/odin/push", { method: "POST", body: JSON.stringify({ taskId: "plan.example.1::line.person" }) });
    expect(res.status).toBe(503);
  });

  it("refuses a token shorter than 16 characters at startup", () => {
    expect(() => createMilServer({ mil: mil(), token: "too-short" })).toThrow(/16 characters/);
  });
});
