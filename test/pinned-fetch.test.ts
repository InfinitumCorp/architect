import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { HttpInstrument, isBlockedAddress } from "../src/instruments/http.js";
import { pinnedFetch } from "../src/pinned-fetch.js";
import type { ToolContext } from "../src/instruments/types.js";

const dns = vi.hoisted(() => ({ answers: [] as string[] }));
vi.mock("node:dns/promises", async (original) => ({
  ...(await original<typeof import("node:dns/promises")>()),
  lookup: async () => [{ address: dns.answers.shift() ?? "127.0.0.1", family: 4 }],
}));

let server: Server;
let port = 0;
let hits = 0;

beforeAll(async () => {
  server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    hits++;
    if (req.url === "/gzip") return res.writeHead(200, { "content-encoding": "gzip" }).end(gzipSync("unpacked text"));
    if (req.url === "/empty") return res.writeHead(204).end();
    if (req.url === "/moved") return res.writeHead(302, { location: "/gzip" }).end();
    let body = "";
    for await (const chunk of req) body += chunk;
    res.end(JSON.stringify({ method: req.method, host: req.headers.host, length: req.headers["content-length"], body }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise((done) => server.close(done)));

const local = async () => [{ address: "127.0.0.1", family: 4 }];
const allow = () => false;
const at = (path: string) => new URL(`http://service.example:${port}${path}`);

describe("pinnedFetch", () => {
  it("never connects when the name resolves to a private address", async () => {
    const before = hits;
    await expect(pinnedFetch(at("/"), {}, isBlockedAddress, local)).rejects.toThrow("is not allowed");
    expect(hits).toBe(before);
  });

  it("sends the method, body and length, and keeps the URL's own Host", async () => {
    for (const method of ["POST", "DELETE"]) {
      const res = await pinnedFetch(at("/"), { method, body: "héllo", headers: { HOST: "other.example", "Content-Length": "1" } }, allow, local);
      expect(await res.json()).toEqual({ method, host: `service.example:${port}`, length: "6", body: "héllo" });
    }
  });

  it("unpacks compressed bodies, handles empty ones and leaves redirects to the caller", async () => {
    expect(await (await pinnedFetch(at("/gzip"), {}, allow, local)).text()).toBe("unpacked text");
    expect((await pinnedFetch(at("/empty"), {}, allow, local)).status).toBe(204);
    const moved = await pinnedFetch(at("/moved"), {}, allow, local);
    expect([moved.status, moved.headers.get("location")]).toEqual([302, "/gzip"]);
  });
});

describe("http_get against DNS rebinding", () => {
  it("refuses a name that was public when checked and private when connected", async () => {
    dns.answers = ["93.184.216.34", "127.0.0.1"];
    const before = hits;
    await expect(
      new HttpInstrument().execute("http_get", { url: `http://rebind.example:${port}/` }, {} as ToolContext),
    ).rejects.toThrow("is not allowed");
    expect(hits).toBe(before);
    expect(dns.answers).toEqual([]);
  });
});
