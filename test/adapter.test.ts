import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createActionHandler } from "../src/adapter.js";

let server: Server;
let base: string;
const seen: Array<{ payload: unknown; runId: string }> = [];

beforeAll(async () => {
  const handler = createActionHandler({
    token: "tok",
    actions: {
      echo: { description: "echo", risk: "read", run: (p, ctx) => (seen.push({ payload: p, runId: ctx.runId }), { ok: 1 }) },
      boom: { description: "boom", risk: "write", run: () => { throw new Error("kaput"); } },
    },
  });
  server = createServer(async (req, res) => {
    if (await handler(req, res)) return;
    res.writeHead(404).end("other");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => { server.close(); });

const auth = { authorization: "Bearer tok" };
const post = (p: string, body: string, headers: Record<string, string> = auth) =>
  fetch(`${base}${p}`, { method: "POST", headers, body });

describe("action adapter", () => {
  it("passes through paths outside the contract", async () => {
    const r = await fetch(`${base}/elsewhere`);
    expect(r.status).toBe(404);
    expect(await r.text()).toBe("other");
  });

  it("rejects wrong, different-length and missing tokens", async () => {
    for (const h of [{ authorization: "Bearer nope" }, { authorization: "Bearer t" }, {}]) {
      expect((await fetch(`${base}/architect/v1/actions`, { headers: h })).status).toBe(401);
    }
  });

  it("lists actions without exposing run", async () => {
    const list = await (await fetch(`${base}/architect/v1/actions`, { headers: auth })).json();
    expect(list).toEqual([
      { name: "echo", description: "echo", risk: "read" },
      { name: "boom", description: "boom", risk: "write" },
    ]);
  });

  it("runs an action with payload and runId, defaulting non-object payloads", async () => {
    const r = await post("/architect/v1/actions/echo", JSON.stringify({ runId: "r1", payload: { a: 1 } }));
    expect(await r.json()).toEqual({ ok: true, result: { ok: 1 } });
    await post("/architect/v1/actions/echo", JSON.stringify({ payload: "str" }));
    expect(seen).toEqual([{ payload: { a: 1 }, runId: "r1" }, { payload: {}, runId: "" }]);
  });

  it("404s unknown and prototype-named actions", async () => {
    expect((await post("/architect/v1/actions/nothing", "{}")).status).toBe(404);
    expect((await post("/architect/v1/actions/constructor", "{}")).status).toBe(404);
    expect((await post("/architect/v1/actions/__proto__", "{}")).status).toBe(404);
  });

  it("returns 400 for thrown errors, invalid JSON and malformed names", async () => {
    const boom = await post("/architect/v1/actions/boom", "{}");
    expect(boom.status).toBe(400);
    expect(await boom.json()).toEqual({ ok: false, error: "kaput" });
    expect((await post("/architect/v1/actions/echo", "{not json")).status).toBe(400);
    expect((await post("/architect/v1/actions/%E0%A4%A", "{}")).status).toBe(400);
  });

  it("rejects bodies over 1MB and unsupported methods", async () => {
    const big = await post("/architect/v1/actions/echo", JSON.stringify({ payload: { x: "a".repeat(1_100_000) } }));
    expect(big.status).toBe(400);
    expect((await fetch(`${base}/architect/v1/actions/echo`, { method: "DELETE", headers: auth })).status).toBe(405);
    expect((await fetch(`${base}/architect/v1/actions/echo`, { headers: auth })).status).toBe(405);
  });
});
