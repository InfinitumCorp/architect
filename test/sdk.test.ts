import { describe, expect, it } from "vitest";
import { ArchitectClient, ArchitectError } from "../src/sdk.js";

function client(handler: (url: string, init?: RequestInit) => Response | Promise<Response>, token?: string) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  }) as unknown as typeof fetch;
  return { c: new ArchitectClient({ baseUrl: "http://x/", token, fetch: f }), calls };
}

describe("ArchitectClient", () => {
  it("sends auth header and JSON body, strips trailing slash", async () => {
    const { c, calls } = client(() => new Response(JSON.stringify({ id: "r1" }), { status: 200 }), "tok");
    await c.run({ goal: "g" });
    expect(calls[0].url).toBe("http://x/v1/runs");
    const h = calls[0].init!.headers as Record<string, string>;
    expect(h.authorization).toBe("Bearer tok");
    expect(h["content-type"]).toBe("application/json");
  });

  it("throws ArchitectError with server error message", async () => {
    const { c } = client(() => new Response(JSON.stringify({ error: "nope" }), { status: 400 }));
    await expect(c.getRun("a")).rejects.toMatchObject({ status: 400, message: "nope" });
  });

  it("wraps non-JSON error bodies in ArchitectError", async () => {
    const { c } = client(() => new Response("<html>bad gateway</html>", { status: 502, statusText: "Bad Gateway" }));
    const err = await c.getRun("a").catch((e) => e);
    expect(err).toBeInstanceOf(ArchitectError);
    expect(err.status).toBe(502);
    expect(err.message).toBe("Bad Gateway");
  });

  it("wraps non-JSON success bodies in ArchitectError", async () => {
    const { c } = client(() => new Response("oops", { status: 200 }));
    await expect(c.getRun("a")).rejects.toBeInstanceOf(ArchitectError);
  });

  it("encodes the product in signal()", async () => {
    const { c, calls } = client(() => new Response(JSON.stringify({ accepted: true, started: false }), { status: 200 }));
    await c.signal("a/b", "t", {});
    expect(calls[0].url).toBe("http://x/v1/signals/a%2Fb");
  });

  it("waitForRun returns on terminal status and times out otherwise", async () => {
    let n = 0;
    const { c } = client(() => new Response(JSON.stringify({ status: ++n < 2 ? "running" : "succeeded" }), { status: 200 }));
    expect((await c.waitForRun("r", { intervalMs: 1 })).status).toBe("succeeded");
    const { c: c2 } = client(() => new Response(JSON.stringify({ status: "running" }), { status: 200 }));
    await expect(c2.waitForRun("r", { intervalMs: 1, timeoutMs: 5 })).rejects.toMatchObject({ status: 408 });
  });

  it("events() streams until terminal run.status and errors on failed open", async () => {
    const sse = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
    const body = sse({ type: "step", data: {} }) + sse({ type: "run.status", data: { status: "succeeded" } }) + sse({ type: "late", data: {} });
    const { c, calls } = client(() => new Response(body, { status: 200 }), "t k");
    const types: string[] = [];
    for await (const ev of c.events("r1")) types.push(ev.type);
    expect(types).toEqual(["step", "run.status"]);
    expect(calls[0].url).toContain("?token=t%20k");
    const { c: bad } = client(() => new Response("no", { status: 404 }));
    await expect((async () => { for await (const _ of bad.events("r")) { /* */ } })()).rejects.toMatchObject({ status: 404 });
  });
});
