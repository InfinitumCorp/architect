import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fetchPublic } from "../src/instruments/http.js";
import { WorkspaceInstrument } from "../src/instruments/workspace.js";
import { runShell } from "../src/mentions.js";
import { runCommandLine } from "../src/proc.js";

const ctx = { runId: "run_a", addEvidence: () => {} } as never;

describe("workspace file patterns stay inside the workspace", () => {
  async function setup() {
    const base = await mkdtemp(path.join(os.tmpdir(), "arch-confine-"));
    const root = path.join(base, "ws");
    await mkdir(root);
    await writeFile(path.join(base, "secret.txt"), "TOPSECRET");
    await writeFile(path.join(root, "inside.txt"), "hello");
    return { base, ws: new WorkspaceInstrument(root, { sandbox: "off" }) };
  }

  it.each(["../*", "../**/*.txt", "*/../../*"])("workspace_glob %s", async (pattern) => {
    const { ws } = await setup();
    expect((await ws.execute("workspace_glob", { pattern }, ctx)).text).not.toContain("secret");
  });

  it("workspace_search does not read outside through its glob", async () => {
    const { base, ws } = await setup();
    for (const glob of ["../*", `${base.replace(/\\/g, "/")}/*`]) {
      expect((await ws.execute("workspace_search", { pattern: "TOPSECRET", glob }, ctx)).text).toBe("No matches.");
    }
    expect((await ws.execute("workspace_search", { pattern: "hello" }, ctx)).text).toContain("inside.txt:1");
  });
});

describe("command time limits", () => {
  // The shell starts node, which starts another node that holds the output pipes open.
  const child = "setTimeout(()=>{},60000)";
  const parent = `require('child_process').spawn(process.execPath,['-e','${child}'],{stdio:'inherit'});setTimeout(()=>{},60000)`;
  const command = `node -e "${parent}"`;

  it("ends the command and everything it started", async () => {
    const started = Date.now();
    const r = await runCommandLine(command, { timeoutMs: 1_500 });
    expect(r.timedOut).toBe(true);
    expect(r.code).not.toBe(0);
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 30_000);

  it("reports a timeout from the shell helper, and success otherwise", async () => {
    expect(await runShell(command, process.cwd(), 1_500)).toMatchObject({ timedOut: true });
    expect(await runShell('node -e "console.log(41+1)"', process.cwd())).toMatchObject({ code: 0, timedOut: false, output: "42\n" });
  }, 30_000);
});

describe("redirects", () => {
  afterEach(() => vi.unstubAllGlobals());

  async function follow(status: number, location: string, init: RequestInit) {
    const seen: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal("fetch", async (url: URL, i: RequestInit) => {
      seen.push({ url: String(url), init: i });
      return seen.length === 1 ? new Response(null, { status, headers: { location } }) : new Response("ok");
    });
    await fetchPublic(new URL("https://93.184.216.34/a"), init);
    return seen[1]!.init;
  }

  const headers = { authorization: "Bearer t", "X-Api-Key": "k", cookie: "c=1", accept: "text/plain", "content-type": "application/json" };

  it("drops credentials when the redirect leaves the origin", async () => {
    const next = await follow(307, "https://1.1.1.1/b", { method: "POST", body: "{}", headers });
    expect(Object.keys(next.headers as object).sort()).toEqual(["accept", "content-type"]);
  });

  it("keeps them on the same origin", async () => {
    const next = await follow(307, "/b", { method: "POST", body: "{}", headers });
    expect(next.headers).toEqual(headers);
    expect(next).toMatchObject({ method: "POST", body: "{}" });
  });

  it("refuses a redirect to a host the run blocks or does not allow", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", async () => (calls++, new Response(null, { status: 302, headers: { location: "https://1.1.1.1/b" } })));
    await expect(fetchPublic(new URL("https://93.184.216.34/a"), {}, { block: ["1.1.1.1"] })).rejects.toThrow(/redirect refused.*block list/);
    await expect(fetchPublic(new URL("https://93.184.216.34/a"), {}, { allow: ["93.184.216.34"] })).rejects.toThrow(/allow list/);
    expect(calls).toBe(2);
  });

  it.each([301, 302, 303])("turns a POST into a GET after %i", async (status) => {
    const next = await follow(status, "/b", { method: "POST", body: "{}", headers });
    expect(next.method).toBe("GET");
    expect(next.body).toBeUndefined();
    expect(next.headers).not.toHaveProperty("content-type");
  });
});
