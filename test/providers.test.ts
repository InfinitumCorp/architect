import { describe, expect, it } from "vitest";
import { AnthropicCompatBrain } from "../src/brains/anthropic-compat.js";
import { OpenAICompatBrain } from "../src/brains/openai.js";
import { customCandidates } from "../src/brains/providers.js";
import { parseProviders } from "../src/brains/providers-schema.js";
import { RouterBrain } from "../src/brains/router.js";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const oai = (text: string) => ({ model: "m", choices: [{ message: { content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
const req = { system: "s", messages: [{ role: "user" as const, content: "hi" }], tools: [] };
const text = (r: { content: Array<{ type: string; text?: string }> }) => r.content.map((c) => c.text ?? "").join("");
const mistral = { name: "mistral", kind: "openai", baseUrl: "https://api.mistral.ai/v1", apiKeyEnv: "MISTRAL_API_KEY", smart: ["mistral-large-latest"], fast: ["mistral-small-latest"], priority: 20 };

describe("parseProviders", () => {
  it("accepts a valid entry and keeps its fields", () => {
    const p = parseProviders([mistral]);
    expect(p.warnings).toEqual([]);
    expect(p.entries[0]).toMatchObject({ name: "mistral", kind: "openai", priority: 20 });
  });
  it("rejects literal keys without echoing them", () => {
    const secret = "sk-live-SECRET123";
    const p = parseProviders([
      { ...mistral, apiKey: secret },
      { ...mistral, name: "b", apiKeyEnv: secret },
      { ...mistral, name: "c", headers: { Authorization: `Bearer ${secret}` } },
    ]);
    expect(p.entries).toHaveLength(0);
    expect(p.warnings).toHaveLength(3);
    expect(p.warnings.join("\n")).not.toContain("SECRET123");
  });
  it("skips bad entries with one warning each and keeps the good ones", () => {
    const p = parseProviders([{ name: "x", kind: "nope" }, mistral, { ...mistral, name: "off", enabled: false }, { name: "y", kind: "openai" }]);
    expect(p.entries.map((e) => e.name)).toEqual(["mistral"]);
    expect(p.warnings).toHaveLength(2);
    expect(parseProviders({ not: "an array" }).warnings).toHaveLength(1);
  });
});

describe("adapters", () => {
  it("openai kind: custom headers, bearer key from the env var", async () => {
    let seen: Request | undefined;
    const f = (async (u: string, init: RequestInit) => ((seen = new Request(u, init)), json(200, oai("hello")))) as unknown as typeof fetch;
    const c = customCandidates({ AI_PROVIDERS_JSON: JSON.stringify([{ ...mistral, headers: { "x-app": "a" } }]), MISTRAL_API_KEY: "k1" }, () => {}, f);
    expect(text(await c.find((x) => x.tier === "strong")!.brain.turn(req))).toBe("hello");
    expect(seen!.headers.get("authorization")).toBe("Bearer k1");
    expect(seen!.headers.get("x-app")).toBe("a");
    expect(seen!.url).toBe("https://api.mistral.ai/v1/chat/completions");
  });
  it("anthropic kind: x-api-key + version, tool_use passes through", async () => {
    let seen: Request | undefined;
    let body: { tools?: unknown[]; model?: string } = {};
    const f = (async (u: string, init: RequestInit) => {
      seen = new Request(u, init);
      body = JSON.parse(String(init.body));
      return json(200, { model: "claude-x", stop_reason: "tool_use", content: [{ type: "thinking" }, { type: "tool_use", id: "t1", name: "go", input: { a: 1 } }], usage: { input_tokens: 3, output_tokens: 2 } });
    }) as unknown as typeof fetch;
    const b = new AnthropicCompatBrain({ baseUrl: "https://api.anthropic.com", model: "claude-x", apiKey: "k2", fetch: f });
    const r = await b.turn({ ...req, tools: [{ name: "go", description: "d", input_schema: { type: "object" } }] as never });
    expect(seen!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(seen!.headers.get("x-api-key")).toBe("k2");
    expect(seen!.headers.get("anthropic-version")).toBe("2023-06-01");
    expect(body.tools).toHaveLength(1);
    expect(r.content).toEqual([{ type: "tool_use", id: "t1", name: "go", input: { a: 1 } }]);
    expect(r.stop_reason).toBe("tool_use");
    expect(r.usage?.inputTokens).toBe(3);
  });
});
