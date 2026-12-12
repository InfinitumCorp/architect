import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Brain, TurnRequest } from "../src/brain.js";
import { brainFromEnv, candidatesFrom, hasExplicitModelConfig, loadModelsFile, modelsFromEnv } from "../src/brains/config.js";
import { OpenAICompatBrain, toOpenAIMessages } from "../src/brains/openai.js";
import { RouterBrain, isTransient, trailingErrors } from "../src/brains/router.js";
import { Architect } from "../src/architect.js";
import { WorkspaceInstrument } from "../src/instruments/workspace.js";

/** A fake OpenAI-compatible gateway (stands in for OmniRoute / Ollama). */
type Reply = { status?: number; body: unknown };
let server: Server;
let base: string;
const replies: Record<string, Reply[]> = {};
const seen: Array<{ model: string; body: Record<string, unknown> }> = [];
let dir: string;

const chat = (message: Record<string, unknown>, finish = "stop", model?: string): Reply => ({
  body: { model, choices: [{ message, finish_reason: finish }], usage: { prompt_tokens: 1000, completion_tokens: 100 } },
});
const call = (name: string, args: unknown, id = `call_${name}`) => chat({ content: null, tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, "tool_calls");

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "architect-models-"));
  server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    if (req.url?.endsWith("/models")) {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: "qwen3:8b" }, { id: "auto" }] }));
      return;
    }
    const body = JSON.parse(raw) as Record<string, unknown>;
    const model = String(body.model);
    seen.push({ model, body });
    const r = replies[model]?.shift() ?? { status: 500, body: { error: { message: `no reply scripted for ${model}` } } };
    res.writeHead(r.status ?? 200, { "content-type": "application/json" }).end(JSON.stringify(r.body));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
});
afterAll(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});
beforeEach(() => {
  seen.length = 0;
  for (const k of Object.keys(replies)) delete replies[k];
});

const brain = (model: string, extra: Partial<ConstructorParameters<typeof OpenAICompatBrain>[0]> = {}) =>
  new OpenAICompatBrain({ baseUrl: base, model, ...extra });

const DRAFT = {
  summary: "Write hello.txt",
  permissions: ["workspace.write", "workspace.read"],
  startUrl: null,
  steps: [{ title: "Write", instruction: "write hello.txt containing hi", instruments: ["workspace"], checkpoint: false }],
  successCriteria: ["hello.txt contains hi"],
};

describe("OpenAI-compatible brain", () => {
  it("translates tools, tool results and screenshots, and reads tool calls back", async () => {
    replies["qwen3:8b"] = [call("workspace_read", { path: "a.txt" })];
    const req: TurnRequest = {
      system: "sys",
      tools: [{ name: "workspace_read", description: "read", input_schema: { type: "object", properties: { path: { type: "string" } } } }],
      messages: [
        { role: "user", content: "go" },
        { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "browser_screenshot", input: {} }] },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "t1",
              content: [
                { type: "text", text: "<tool_output>page</tool_output>" },
                { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
              ],
            },
          ],
        },
      ],
    };
    const out = await brain("qwen3:8b", { price: [1, 2] }).turn(req);
    expect(out.stop_reason).toBe("tool_use");
    expect(out.content[0]).toMatchObject({ type: "tool_use", name: "workspace_read", input: { path: "a.txt" } });
    expect(out.usage?.costUsd).toBeCloseTo((1000 * 1 + 100 * 2) / 1e6);

    const sent = seen[0]!.body as { messages: Array<Record<string, unknown>>; tools: Array<{ function: { name: string } }> };
    expect(sent.tools[0]!.function.name).toBe("workspace_read");
    expect(sent.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool"]);
    expect(sent.messages[3]!.content).toContain("[screenshot omitted");
  });

  it("sends screenshots as image parts to vision models", () => {
    const msgs = toOpenAIMessages(
      "s",
      [
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "t", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "QQ" } }] }],
        },
      ],
      true,
    );
    expect(msgs[2]).toMatchObject({ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,QQ" } }] });
  });

  it("composes a Score from JSON, retrying once when the first reply is invalid", async () => {
    replies["qwen3:8b"] = [chat({ content: "Sure! ```json\n{\"summary\": 1}\n```" }), chat({ content: "```json\n" + JSON.stringify(DRAFT) + "\n```" })];
    const { draft } = await brain("qwen3:8b").compose("sys", "goal");
    expect(draft.steps[0]!.title).toBe("Write");
    expect(seen).toHaveLength(2);
  });

  it("sends no tools field for a turn without tools", async () => {
    replies["qwen3:8b"] = [chat({ content: "done" })];
    await brain("qwen3:8b").turn({ system: "s", messages: [{ role: "user", content: "go" }], tools: [] });
    expect(seen[0]!.body).not.toHaveProperty("tools");
    expect(seen[0]!.body).not.toHaveProperty("tool_choice");
  });

  it("probes the endpoint for the model", async () => {
    expect(await brain("qwen3:8b").probe()).toMatchObject({ ok: true, listed: true });
    expect(await brain("missing-model").probe()).toMatchObject({ ok: true, listed: false });
  });
});

describe("automatic model router", () => {
  const req = (over: Partial<TurnRequest> = {}): TurnRequest => ({ system: "s", messages: [{ role: "user", content: "go" }], tools: [], ...over });

  it("classifies plan, act, recover and verify calls", () => {
    const r = new RouterBrain([{ id: "a", tier: "fast", brain: brain("a") }], { act: "fast" });
    expect(r.classify(req())).toEqual({ task: "act", tier: "fast" });
    expect(r.classify(req({ tools: [{ name: "submit_verdict", input_schema: { type: "object" } }] }))).toEqual({ task: "verify", tier: "strong" });
    const failing = { role: "user" as const, content: [{ type: "tool_result" as const, tool_use_id: "x", content: "boom", is_error: true }] };
    const toolCall = { role: "assistant" as const, content: [{ type: "tool_use" as const, id: "x", name: "t", input: {} }] };
    const msgs = [{ role: "user" as const, content: "go" }, toolCall, failing, toolCall, failing];
    expect(trailingErrors(msgs)).toBe(2);
    expect(r.classify(req({ messages: msgs }))).toEqual({ task: "recover", tier: "balanced" });
  });

  it("prefers the cheapest model of the needed tier and fails over when it errors", async () => {
    let t = 0;
    const r = new RouterBrain(
      [
        { id: "claude", tier: "strong", cost: 5, brain: brain("strong-model") },
        { id: "free-a", tier: "fast", cost: 0, brain: brain("free-a") },
        { id: "free-b", tier: "fast", cost: 1, brain: brain("free-b") },
      ],
      { act: "fast", cooldownMs: 1000 },
      () => t,
    );
    const used: string[] = [];
    r.onRoute = (d) => used.push(d.used);

    replies["free-a"] = [{ status: 429, body: { error: { message: "rate limited" } } }];
    replies["free-b"] = [chat({ content: "ok" }), chat({ content: "ok again" })];
    const out = await r.turn(req());
    expect(out.model).toBe("free-b");
    // free-a is cooling down, so the next call goes straight to free-b.
    await r.turn(req());
    expect(seen.map((s) => s.model)).toEqual(["free-a", "free-b", "free-b"]);

    // Verification needs the strong tier.
    replies["strong-model"] = [chat({ content: "verdict" })];
    await r.turn(req({ tools: [{ name: "submit_verdict", input_schema: { type: "object" } }] }));
    expect(used).toEqual(["free-b", "free-b", "claude"]);

    // After the cooldown free-a is tried first again.
    t = 2000;
    expect(r.order("fast")[0]!.id).toBe("free-a");
  });

  it("falls back to a weaker tier when no strong model is available", async () => {
    const r = new RouterBrain([{ id: "only", tier: "balanced", brain: brain("only") }]);
    replies.only = [chat({ content: JSON.stringify(DRAFT) })];
    const { draft, model } = await r.compose("s", "p");
    expect(draft.summary).toBe("Write hello.txt");
    expect(model).toBe("only");
  });

  it("bills the attempts of a model that could not compose to the model that could", async () => {
    const bad = chat({ content: "{\"summary\": 1}" });
    const r = new RouterBrain([
      { id: "weak", tier: "strong", priority: 1, brain: brain("weak", { price: [1, 10] }) },
      { id: "good", tier: "strong", priority: 2, brain: brain("good", { price: [1, 10] }) },
    ]);
    replies.weak = [bad, bad, bad];
    replies.good = [chat({ content: JSON.stringify(DRAFT) })];
    const { usage, model } = await r.compose("s", "p");
    expect(model).toBe("good");
    // Four answered calls of 1000 in / 100 out each.
    expect(usage).toMatchObject({ inputTokens: 4000, outputTokens: 400 });
    expect(usage!.costUsd).toBeCloseTo((4000 * 1 + 400 * 10) / 1e6, 9);
  });

  it("keeps the spend of failed compose attempts on the error when every model fails", async () => {
    const r = new RouterBrain([{ id: "weak", tier: "strong", brain: brain("weak", { price: [1, 10] }) }], { retryDelaysMs: [] });
    replies.weak = [chat({ content: "{}" }), chat({ content: "{}" }), { status: 503, body: { error: { message: "busy" } } }];
    const err = (await r.compose("s", "p").catch((e: unknown) => e)) as { usage?: { inputTokens: number } };
    expect(err.usage).toMatchObject({ inputTokens: 2000, outputTokens: 200 });
  });

  it("reports every failure when all models are down", async () => {
    const r = new RouterBrain([{ id: "x", tier: "fast", brain: brain("x") }]);
    r.sleep = async () => {};
    await expect(r.turn(req())).rejects.toThrow(/every model failed.*x \(/);
  });

  it("goes round again after a transient failure of every model", async () => {
    const r = new RouterBrain([{ id: "x", tier: "fast", brain: brain("x") }], { act: "fast" });
    const waits: number[] = [];
    r.sleep = async (ms) => void waits.push(ms);
    replies.x = [{ status: 503, body: { error: { message: "overloaded" } } }, chat({ content: "back" })];
    const out = await r.turn(req());
    expect(out.model).toBe("x");
    expect(waits).toEqual([2000]);
    expect(seen.map((s) => s.model)).toEqual(["x", "x"]);
  });

  it("gives up after the configured retry rounds", async () => {
    const r = new RouterBrain([{ id: "x", tier: "fast", brain: brain("x") }], { act: "fast", retryDelaysMs: [5, 10] });
    const waits: number[] = [];
    r.sleep = async (ms) => void waits.push(ms);
    await expect(r.turn(req())).rejects.toThrow(/every model failed/);
    expect(waits).toEqual([5, 10]);
    expect(seen).toHaveLength(3);
  });

  it("does not retry an error that will not clear on its own", async () => {
    const r = new RouterBrain([{ id: "x", tier: "fast", brain: brain("x") }], { act: "fast" });
    const waits: number[] = [];
    r.sleep = async (ms) => void waits.push(ms);
    replies.x = [{ status: 401, body: { error: { message: "invalid api key" } } }];
    await expect(r.turn(req())).rejects.toThrow(/every model failed/);
    expect(waits).toEqual([]);
    expect(seen).toHaveLength(1);
  });

  it("tells transient failures from permanent ones", () => {
    for (const m of ["fetch failed", "write ECONNRESET", "429 Too Many Requests", "HTTP 503: overloaded", "request timed out", "connect ETIMEDOUT 1.2.3.4:443"]) expect(isTransient(m), m).toBe(true);
    for (const m of ["401 invalid api key", "400 bad request: model not found", "unknown model \"x\"", "HTTP 4290 bytes"]) expect(isTransient(m), m).toBe(false);
  });
});

describe("Architect on open models", () => {
  it("plans with the strong model, acts with the fast one, and prices each call", async () => {
    const ws = new WorkspaceInstrument(path.join(dir, "ws"));
    await mkdir(ws.root, { recursive: true });
    const router = new RouterBrain(
      [
        { id: "omniroute/auto", tier: "strong", brain: brain("auto", { price: [1, 1] }) },
        { id: "ollama/qwen3", tier: "fast", brain: brain("qwen3:8b") },
      ],
      { act: "fast" },
    );
    replies.auto = [
      chat({ content: JSON.stringify(DRAFT) }, "stop", "claude-via-omniroute"),
      call("submit_verdict", { passed: true, summary: "file written", criteria: [{ criterion: "hello.txt contains hi", met: true, evidence: "read back" }] }),
    ];
    replies["qwen3:8b"] = [call("workspace_write", { path: "hello.txt", content: "hi" }), call("step_complete", { summary: "wrote hello.txt" })];

    const architect = new Architect({ brain: router, instruments: [ws], dataDir: path.join(dir, "data") });
    const run = await architect.run("Write hello.txt containing hi", { autonomy: "autopilot" });

    expect(run.status, run.error).toBe("succeeded");
    expect(await readFile(path.join(ws.root, "hello.txt"), "utf8")).toBe("hi");
    expect(seen.map((s) => s.model)).toEqual(["auto", "qwen3:8b", "qwen3:8b", "auto"]);
    // Two priced calls on the strong model (1100 tokens each at $1/M); the local model is free.
    expect(run.usage.costUsd).toBeCloseTo(2 * 1100 / 1e6, 6);
  });
});

describe("model configuration", () => {
  it("routes through OmniRoute with open-model backups and never adds Claude on its own", () => {
    const cfg = modelsFromEnv({ OMNIROUTE_URL: "http://localhost:20128/v1", OMNIROUTE_FAST_MODEL: "qwen3:8b", ANTHROPIC_API_KEY: "x", CLOUDFLARE_ACCOUNT_ID: "acct", CLOUDFLARE_AI_TOKEN: "t" });
    expect(cfg.models.map((m) => `${m.tier}:${m.model}`)).toEqual(["balanced:auto", "fast:qwen3:8b", "strong:@cf/openai/gpt-oss-120b", "fast:@cf/openai/gpt-oss-20b"]);
    expect(cfg.models.every((m) => m.provider === "openai")).toBe(true);
    // Nothing configured: OmniRoute if it runs locally, else the built-in free model (no key).
    expect(modelsFromEnv({}).models.map((m) => [m.provider === "openai" && m.baseUrl, m.model])).toEqual([
      ["http://localhost:20128/v1", "auto"],
      ["https://rchtch.app/free/v1", "@cf/zai-org/glm-4.7-flash"],
    ]);
    expect(modelsFromEnv({ ARCHITECT_FREE: "off" }).models).toHaveLength(1);
    expect(modelsFromEnv({ ARCHITECT_FREE_URL: "http://localhost:8787/free/v1" }).models[1]).toMatchObject({ baseUrl: "http://localhost:8787/free/v1" });
    const b = brainFromEnv({ OMNIROUTE_URL: "http://localhost:20128/v1" }, dir);
    expect(b).toBeInstanceOf(RouterBrain);
    expect((b as RouterBrain).candidates).toHaveLength(1);
  });

  it("keeps secrets out of the models file", async () => {
    const file = path.join(dir, "bad.models.json");
    await writeFile(file, JSON.stringify({ models: [{ provider: "openai", baseUrl: base, model: "m", tier: "fast", apiKey: "sk-live" }] }));
    expect(() => loadModelsFile(file)).toThrow(/apiKey|Unrecognized/);
  });

  it("loads the example file", () => {
    const cfg = loadModelsFile(path.resolve("architect.models.example.json"));
    expect(cfg.models.map((m) => (m.provider === "google" ? `google:${m.pick}` : m.model))).toEqual([
      "google:best", "google:auto", "qwen3:8b", "qwen3:32b", "deepseek-v3.2", "kimi-k3", "glm4", "auto", "claude-opus-5-5",
    ]);
    expect(cfg.policy?.act).toBe("fast");
  });

  it("takes Gemini (AI Studio) as an ordinary OpenAI-compatible entry, key from the env", async () => {
    const file = path.join(dir, "gemini.models.json");
    const entry = { provider: "openai", id: "gemini/flash-lite", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.5-flash-lite", tier: "fast", apiKeyEnv: "GEMINI_API_KEY" };
    await writeFile(file, JSON.stringify({ models: [entry] }));
    const [c] = candidatesFrom(loadModelsFile(file), { GEMINI_API_KEY: "test-key" });
    expect(c).toMatchObject({ id: "gemini/flash-lite", tier: "fast" });
    expect(c!.brain).toBeInstanceOf(OpenAICompatBrain);
    expect((c!.brain as OpenAICompatBrain).baseUrl).toBe(entry.baseUrl);
    expect((c!.brain as unknown as { opts: { apiKey?: string } }).opts.apiKey).toBe("test-key");
    // A key in the env now also puts the Google provider first (auto/best), ahead of every other provider.
    expect(modelsFromEnv({ GEMINI_API_KEY: "test-key" }).models[0]).toMatchObject({ provider: "google", pick: "best" });
    expect(modelsFromEnv({}).models.some((m) => m.provider === "google")).toBe(false);
  });

  it("defaults to OmniRoute's open models when nothing is configured; Claude is opt-in only", () => {
    const b: Brain = brainFromEnv({}, dir);
    expect(b).toBeInstanceOf(RouterBrain);
    expect(brainFromEnv({ ARCHITECT_BRAIN: "anthropic" }, dir)).not.toBeInstanceOf(RouterBrain);
  });

  it("treats the OmniRoute default as implicit so the hosted Worker can keep Workers AI", () => {
    expect(hasExplicitModelConfig({})).toBe(false);
    expect(modelsFromEnv({}).models.length).toBeGreaterThan(0);
    expect(hasExplicitModelConfig({ OMNIROUTE_URL: "http://localhost:20128/v1" })).toBe(true);
    expect(hasExplicitModelConfig({ ANTHROPIC_API_KEY: "x" })).toBe(true);
    expect(hasExplicitModelConfig({ ARCHITECT_BRAIN: "anthropic" })).toBe(true);
    expect(hasExplicitModelConfig({ GROQ_API_KEY: "g" })).toBe(true);
    expect(hasExplicitModelConfig({ CLOUDFLARE_ACCOUNT_ID: "acct" })).toBe(false);
    expect(hasExplicitModelConfig({ CLOUDFLARE_ACCOUNT_ID: "acct", CLOUDFLARE_AI_TOKEN: "t" })).toBe(true);
  });
});

describe("spend of unusable replies", () => {
  it("bills a reply whose tool arguments are malformed", async () => {
    replies["qwen3:8b"] = [chat({ content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "x", arguments: "{bad" } }] }, "length")];
    const err = await brain("qwen3:8b").turn({ system: "s", tools: [], messages: [{ role: "user", content: "go" }] }).catch((e: unknown) => e);
    const { spentBy } = await import("../src/usage.js");
    expect(String(err)).toMatch(/malformed tool arguments/);
    expect(spentBy(err)).toMatchObject({ inputTokens: 1000, outputTokens: 100 });
  });

  it("adds what a failed model spent to the next model's answer, or to the final error", async () => {
    const { MultiModelBrain } = await import("../src/brains/providers.js");
    const { chargeError, spentBy } = await import("../src/usage.js");
    const spent = { inputTokens: 500, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.01 };
    const failing: Brain = {
      model: "a",
      compose: async () => { throw chargeError(new Error("bad score"), spent); },
      turn: async () => { throw chargeError(new Error("bad turn"), spent); },
    };
    const ok: Brain = {
      model: "b",
      compose: async () => { throw new Error("unused"); },
      turn: async () => ({ content: [], stop_reason: "end_turn", usage: { ...spent, costUsd: 0.02 } }),
    };
    const multi = new MultiModelBrain("custom", ["a", "b"], (id) => (id === "a" ? failing : ok));
    const out = await multi.turn({ system: "s", tools: [], messages: [{ role: "user", content: "go" }] });
    expect(out.usage).toMatchObject({ inputTokens: 1000, outputTokens: 100, costUsd: 0.03 });
    const allFail = new MultiModelBrain("custom", ["a", "a2"], () => failing);
    const err = await allFail.turn({ system: "s", tools: [], messages: [{ role: "user", content: "go" }] }).catch((e: unknown) => e);
    expect(spentBy(err)).toMatchObject({ inputTokens: 1000, costUsd: 0.02 });
  });
});

describe("model settings from the environment", () => {
  it("treats empty OmniRoute values as unset and reads the extra model's tier loosely", () => {
    const m = modelsFromEnv({ OMNIROUTE_URL: "", OMNIROUTE_MODEL: " ", ARCHITECT_FREE: "off" }).models[0]!;
    expect(m).toMatchObject({ baseUrl: "http://localhost:20128/v1", model: "auto" });
    const extra = (tier?: string) =>
      modelsFromEnv({ ARCHITECT_FREE: "off", ARCHITECT_OPENAI_BASE_URL: "https://x.test/v1", ARCHITECT_OPENAI_MODEL: "m", ARCHITECT_OPENAI_TIER: tier }).models.find((x) => x.model === "m")!.tier;
    expect(extra("Strong")).toBe("strong");
    expect(extra(" fast ")).toBe("fast");
    expect(extra("high")).toBe("balanced");
    expect(extra(undefined)).toBe("balanced");
  });

  it("skips a Google entry whose named key is unset instead of using GOOGLE_API_KEY", () => {
    const models = [{ provider: "google" as const, tier: "fast" as const, apiKeyEnv: "MY_GEMINI_KEY" }];
    expect(candidatesFrom({ models }, { GOOGLE_API_KEY: "other-account" })).toHaveLength(0);
    expect(candidatesFrom({ models }, { MY_GEMINI_KEY: "mine", GOOGLE_API_KEY: "other-account" })).toHaveLength(1);
  });
});

describe("gateway errors", () => {
  it("reads an error wrapped in a list, so quota and region messages are recognised", async () => {
    replies["gemini-x"] = [{ status: 429, body: [{ error: { code: 429, message: "Quota exceeded ... limit: 0" } }] }];
    const err = await brain("gemini-x").turn({ system: "s", tools: [], messages: [{ role: "user", content: "go" }] }).catch((e: unknown) => e);
    expect(String(err)).toMatch(/HTTP 429 Quota exceeded \.\.\. limit: 0/);
  });
});

describe("reading JSON from a reply", () => {
  it("ignores a reasoning model's <think> block", async () => {
    const { extractJson } = await import("../src/brains/openai.js");
    expect(extractJson('<think>maybe {"a": 1}? or ```json {"b":2}```</think>\n{"summary": "ok"}')).toEqual({ summary: "ok" });
    expect(extractJson('thinking about {x}</think>```json\n{"summary": "ok"}\n```')).toEqual({ summary: "ok" });
    expect(extractJson('{"summary": "plain"}')).toEqual({ summary: "plain" });
  });
});
