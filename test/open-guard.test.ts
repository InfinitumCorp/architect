import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Architect } from "../src/architect.js";
import { isLoopbackAddress, openRequestProblem } from "../src/open-guard.js";
import { createArchitectServer } from "../src/server.js";
import { ScriptedBrain } from "./helpers.js";

const req = (headers: Record<string, string>, remoteAddress = "127.0.0.1") => ({ headers, socket: { remoteAddress } });
const check = (headers: Record<string, string>, remote?: string, env: NodeJS.ProcessEnv = {}) =>
  openRequestProblem(req(headers, remote), env);

describe("a server with no token only trusts this computer", () => {
  it.each(["localhost:7337", "127.0.0.1:7337", "[::1]:7337", "app.localhost:7337"])("accepts %s", (host) => {
    expect(check({ host })).toBeUndefined();
    expect(check({ host, origin: `http://${host}` })).toBeUndefined();
  });

  it("accepts the browser extension and non-browser clients", () => {
    expect(check({ host: "localhost:7337", origin: "chrome-extension://abcdef", "sec-fetch-site": "cross-site" })).toBeUndefined();
    expect(check({})).toBeUndefined();
  });

  it("refuses an empty Origin and treats a port-less origin as the default port", () => {
    expect(check({ host: "localhost:7337", origin: "" })).toMatch(/cross-origin/);
    expect(check({ host: "localhost", origin: "http://localhost" })).toBeUndefined();
    expect(check({ host: "localhost", origin: "http://localhost:7337" })).toMatch(/cross-origin/);
  });

  it.each(["https://evil.example", "http://localhost:3000", "null"])("refuses a page from %s", (origin) => {
    expect(check({ host: "localhost:7337", origin })).toMatch(/cross-origin/);
  });

  it("refuses cross-site browser requests that carry no Origin", () => {
    expect(check({ host: "localhost:7337", "sec-fetch-site": "cross-site" })).toMatch(/cross-origin/);
  });

  it.each(["same-origin", "none"])("accepts an Origin-less request with Sec-Fetch-Site %s", (site) => {
    expect(check({ host: "localhost:7337", "sec-fetch-site": site })).toBeUndefined();
  });

  it.each(["::ffff:10.0.0.5", "::ffff:8.8.8.8", "192.168.1.9", "fe80::1"])("refuses a connection from %s", (remote) => {
    expect(check({ host: "localhost:7337" }, remote)).toMatch(/only this computer/);
  });

  it("refuses a DNS name pointed at this machine", () => {
    expect(check({ host: "evil.example:7337", origin: "http://evil.example:7337" })).toMatch(/localhost/);
  });

  it.each(["localhost.:7337", "LOCALHOST", "10.0.0.5:7337", "[fe80::1]:7337"])("accepts the local-name or literal-IP Host %s", (host) => {
    expect(check({ host })).toBeUndefined();
  });

  it.each([".", ":7337", "[::1", "[::1]evil.com", "localhost:80:x", "localhost:abc", "localhost.evil.example"])(
    "refuses the malformed or non-local Host %j",
    (host) => {
      expect(check({ host })).toMatch(/localhost/);
    },
  );

  it("compares Origin to Host case-insensitively and exactly", () => {
    expect(check({ host: "LocalHost:7337", origin: "http://localhost:7337" })).toBeUndefined();
    expect(check({ host: "localhost:7337", origin: "http://LOCALHOST:7337" })).toBeUndefined();
    expect(check({ host: "localhost:7337", origin: "http://localhost:7337.evil.com" })).toMatch(/cross-origin/);
    expect(check({ host: "localhost:7337", origin: "http://localhost" })).toMatch(/cross-origin/);
    expect(check({ host: "localhost:7337", origin: "https://chrome-extension.evil.com" })).toMatch(/cross-origin/);
  });

  it.each(["localhost.:7337", "LOCALHOST:7337", "[::1]", "a.b.localhost.:80"])("accepts Host %s", (host) => {
    expect(check({ host })).toBeUndefined();
  });

  it.each(["localhost.evil.example", "evil.localhost.example:80", "127.0.0.1.evil.com", "[::1", "[::1]evil.com", "[::1]:80x", "localhost:80:x", "localhost:abc", "::1", "999.1.1.1"])(
    "refuses Host %s",
    (host) => {
      expect(check({ host })).toMatch(/localhost/);
    },
  );

  it("refuses other machines unless the network is explicitly opened", () => {
    expect(check({ host: "192.168.1.5:7337" }, "192.168.1.9")).toMatch(/this computer/);
    expect(check({ host: "192.168.1.5:7337" }, "192.168.1.9", { ARCHITECT_OPEN_NETWORK: "1" })).toBeUndefined();
    expect(check({ host: "box:7337", origin: "https://evil.example" }, "192.168.1.9", { ARCHITECT_OPEN_NETWORK: "1" })).toMatch(/cross-origin/);
  });

  it("keeps refusing cross-site fetches without an Origin even on an open network, and only \"1\" opens it", () => {
    const open = { ARCHITECT_OPEN_NETWORK: "1" };
    expect(check({ host: "box:7337", "sec-fetch-site": "cross-site" }, "192.168.1.9", open)).toMatch(/cross-origin/);
    expect(check({ host: "box:7337", "sec-fetch-site": "same-origin" }, "192.168.1.9", open)).toBeUndefined();
    for (const v of ["true", "0", "", " 1"]) {
      expect(check({ host: "192.168.1.5:7337" }, "192.168.1.9", { ARCHITECT_OPEN_NETWORK: v })).toMatch(/this computer/);
    }
  });
});

describe("open server over HTTP", () => {
  let server: Server;
  let tokenServer: Server;

  beforeAll(async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "arch-guard-"));
    const architect = new Architect({ dataDir, brain: new ScriptedBrain([]), instruments: [] });
    server = createArchitectServer({ architect });
    tokenServer = createArchitectServer({ architect, token: "secret" });
    await Promise.all([server, tokenServer].map((s) => new Promise<void>((r) => s.listen(0, "127.0.0.1", r))));
  });
  afterAll(() => {
    server.close();
    tokenServer.close();
  });

  const status = (s: Server, headers: Record<string, string>) =>
    new Promise<number>((resolve, reject) => {
      const port = (s.address() as AddressInfo).port;
      request({ host: "127.0.0.1", port, path: "/v1/approvals", headers }, (res) => {
        res.resume();
        resolve(res.statusCode!);
      })
        .on("error", reject)
        .end();
    });

  it("serves its own page and refuses someone else's", async () => {
    expect(await status(server, {})).toBe(200);
    expect(await status(server, { origin: "https://evil.example" })).toBe(403);
    expect(await status(server, { host: "evil.example" })).toBe(403);
  });

  it("leaves a token-protected server to the token", async () => {
    expect(await status(tokenServer, { authorization: "Bearer secret", origin: "https://elsewhere.example", host: "arch.example" })).toBe(200);
    expect(await status(tokenServer, {})).toBe(401);
  });
});

describe("isLoopbackAddress", () => {
  it.each(["127.0.0.1", "127.5.5.5", "::1", "0:0:0:0:0:0:0:1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::1%lo", "::FFFF:127.0.0.1", "0::1"])("accepts %s", (a) => {
    expect(isLoopbackAddress(a)).toBe(true);
  });
  it.each(["", "127.999.1.1", "127.0.0.1.evil.com", "::2", "::ffff:8.8.8.8", "10.0.0.1", "localhost", "::ffff:7f00:1:1", "1::1", "::1::1"])("rejects %s", (a) => {
    expect(isLoopbackAddress(a)).toBe(false);
  });
});
