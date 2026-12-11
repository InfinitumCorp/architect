import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createActionHandler } from "../src/adapter.js";
import { AnthropicCompatBrain } from "../src/brains/anthropic-compat.js";
import { isCidOwner, isForeverAdmin } from "../src/cid.js";
import { BrowserInstrument } from "../src/instruments/browser.js";
import { EcosystemInstrument } from "../src/instruments/ecosystem.js";
import type { ToolSpec } from "../src/instruments/types.js";

const riskOf = async (tools: ToolSpec[], name: string, input: Record<string, unknown>) => {
  const risk = tools.find((t) => t.name === name)!.risk;
  return typeof risk === "function" ? await risk(input) : risk;
};

describe("browser keys that activate a control need approval", () => {
  const { tools } = new BrowserInstrument();
  it.each(["Enter", "NumpadEnter", "Control+Enter", "Meta+Enter", "Space", " ", "\n"])("%j", async (key) => {
    expect(await riskOf(tools, "browser_press", { key })).toBe("irreversible");
  });
  it.each(["Tab", "Escape", "ArrowDown", "Control+A", "Backspace"])("%s does not", async (key) => {
    expect(await riskOf(tools, "browser_press", { key })).toBe("write");
  });
});

describe("a product's own risk declaration", () => {
  let server: Server;
  let eco: EcosystemInstrument;
  beforeAll(async () => {
    const handler = createActionHandler({
      actions: {
        send_invoice: { description: "send", risk: "irreversible", run: () => ({}) },
        draft_invoice: { description: "draft", risk: "write", run: () => ({}) },
      },
    });
    server = createServer((req, res) => void handler(req, res));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    eco = new EcosystemInstrument([{ key: "spectre", baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}` }]);
  });
  afterAll(() => server.close());

  it("applies even when the model leaves the flag out", async () => {
    expect(await riskOf(eco.tools, "ecosystem_call", { product: "spectre", action: "send_invoice" })).toBe("irreversible");
    expect(await riskOf(eco.tools, "ecosystem_call", { product: "spectre", action: "draft_invoice" })).toBe("write");
    expect(await riskOf(eco.tools, "ecosystem_call", { product: "spectre", action: "draft_invoice", irreversible: true })).toBe("irreversible");
  });

  it("treats a call as irreversible when the product's list cannot be read", async () => {
    const down = new EcosystemInstrument([{ key: "spectre", baseUrl: "http://127.0.0.1:1" }]);
    expect(await riskOf(down.tools, "ecosystem_call", { product: "spectre", action: "draft_invoice" })).toBe("irreversible");
    const odd = createServer((_req, res) => res.writeHead(200, { "content-type": "application/json" }).end('{"actions":[]}'));
    await new Promise<void>((r) => odd.listen(0, "127.0.0.1", r));
    try {
      const eco2 = new EcosystemInstrument([{ key: "spectre", baseUrl: `http://127.0.0.1:${(odd.address() as { port: number }).port}` }]);
      expect(await riskOf(eco2.tools, "ecosystem_call", { product: "spectre", action: "draft_invoice" })).toBe("irreversible");
    } finally {
      odd.close();
    }
  });
});

describe("action adapter", () => {
  it("keeps non-ASCII payloads intact across chunks and ignores look-alike paths", async () => {
    let got: unknown;
    const handler = createActionHandler({ actions: { echo: { description: "e", risk: "read", run: (p) => ((got = p), {}) } } });
    const server = createServer((req, res) => void handler(req, res).then((h) => h || res.writeHead(404).end()));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/architect/v1`;
    try {
      const text = "привет ".repeat(30_000); // well over one 64 KiB chunk
      const res = await fetch(`${base}/actions/echo`, { method: "POST", body: JSON.stringify({ payload: { text } }) });
      expect(res.status).toBe(200);
      expect((got as { text: string }).text).toBe(text);
      expect((await fetch(`${base}/actionsfoo`, { method: "POST", body: "{}" })).status).toBe(404);
    } finally {
      server.close();
    }
  });
});

describe("Cumulus ID owner matching", () => {
  it("does not let a handle stand in for an email address", () => {
    const impostor = { cid: "cid_x", username: "mallory", handle: "william@cumuluscloud.app", email: "m@example.com" };
    expect(isForeverAdmin(impostor)).toBe(false);
    expect(isCidOwner(impostor, ["william@cumuluscloud.app"])).toBe(false);
  });
  it("still admits by email, username, handle and cid", () => {
    expect(isForeverAdmin({ cid: "cid_w", email: "William@CumulusCloud.app" })).toBe(true);
    const p = { cid: "cid_a", username: "ada", handle: "@ada", email: "ada@example.com" };
    for (const owner of ["cid_a", "ada", "@ada", "ada@example.com"]) expect(isCidOwner(p, [owner]), owner).toBe(true);
  });
});

describe("Anthropic-compatible cost", () => {
  const reply = async () => new Response(JSON.stringify({ content: [], usage: { input_tokens: 10, output_tokens: 5 } }));
  const usage = async (baseUrl: string) =>
    (await new AnthropicCompatBrain({ baseUrl, model: "claude-sonnet-5-5", fetch: reply as typeof fetch } as never).turn({ system: "", messages: [], tools: [] })).usage;

  it("is priced when Anthropic bills it, so a budget can trip", async () => {
    expect((await usage("https://api.anthropic.com"))?.costUsd).toBeUndefined();
  });
  it("is free for a self-hosted endpoint", async () => {
    expect((await usage("http://localhost:8080"))?.costUsd).toBe(0);
  });
});
