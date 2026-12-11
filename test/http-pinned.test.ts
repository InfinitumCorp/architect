import { createServer, type Server } from "node:http";
import { gzipSync } from "node:zlib";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pinnedRequest, vettedLookup } from "../src/instruments/http.js";

describe("vettedLookup", () => {
  const call = (resolved: string[], all: boolean) =>
    new Promise<{ err: Error | null; address?: unknown; family?: number }>((done) =>
      vettedLookup(async () => resolved.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })))(
        "rebind.example",
        { all },
        (err, address, family) => done({ err, address, family }),
      ),
    );

  it("refuses a name that resolves to a private address at connect time", async () => {
    expect((await call(["127.0.0.1"], false)).err?.message).toMatch(/not allowed/);
    expect((await call(["93.184.216.34", "10.0.0.5"], true)).err?.message).toMatch(/not allowed/);
    expect((await call(["::ffff:169.254.169.254"], true)).err?.message).toMatch(/not allowed/);
    expect((await call([], false)).err?.message).toMatch(/not allowed/);
  });

  it("hands the socket exactly the checked addresses", async () => {
    expect(await call(["93.184.216.34"], false)).toEqual({ err: null, address: "93.184.216.34", family: 4 });
    expect((await call(["93.184.216.34", "2606:2800:220:1::1"], true)).address).toEqual([
      { address: "93.184.216.34", family: 4 },
      { address: "2606:2800:220:1::1", family: 6 },
    ]);
  });
});

describe("pinnedRequest", () => {
  let server: Server;
  let port = 0;
  const seen: Array<{ method?: string; body: string; host?: string }> = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        seen.push({ method: req.method, body, host: req.headers.host });
        if (req.url === "/gzip") {
          res.writeHead(200, { "content-encoding": "gzip", "content-type": "text/plain" });
          res.end(gzipSync("héllo zipped"));
        } else if (req.url === "/redirect") {
          res.writeHead(302, { location: "/elsewhere", "set-cookie": ["a=1", "b=2"] });
          res.end();
        } else if (req.url === "/empty") {
          res.writeHead(204);
          res.end();
        } else {
          res.writeHead(201, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  // The test server is on loopback: a fake name resolves to it, and the block rule is relaxed for it.
  const local = { resolve: async () => [{ address: "127.0.0.1", family: 4 }], blocked: () => false };
  const at = (path: string) => new URL(`http://api.example.test:${port}${path}`);

  it("never connects when the name resolves somewhere private", async () => {
    await expect(pinnedRequest(at("/"), {}, { resolve: local.resolve })).rejects.toThrow(/not allowed/);
    expect(seen).toHaveLength(0);
  });

  it("sends the method and body and answers with a fetch Response", async () => {
    const res = await pinnedRequest(at("/json"), { method: "POST", body: '{"a":1}', headers: { "content-type": "application/json" } }, local);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: true });
    expect(seen.at(-1)).toMatchObject({ method: "POST", body: '{"a":1}', host: `api.example.test:${port}` });
  });

  it("decodes a gzip body as fetch does", async () => {
    const res = await pinnedRequest(at("/gzip"), {}, local);
    expect(res.headers.get("content-encoding")).toBeNull();
    expect(await res.text()).toBe("héllo zipped");
  });

  it("leaves redirects to the caller and keeps repeated headers", async () => {
    const res = await pinnedRequest(at("/redirect"), {}, local);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/elsewhere");
    expect(res.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
  });

  it("answers a 204 with no body", async () => {
    const res = await pinnedRequest(at("/empty"), {}, local);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
  });
});
