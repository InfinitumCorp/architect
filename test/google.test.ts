import { describe, expect, it } from "vitest";
import { candidatesFrom, hasExplicitModelConfig, modelsFromEnv } from "../src/brains/config.js";
import { GoogleBrain, GooglePool, parseModels, rankModels } from "../src/brains/google.js";

const LIST = [
  "gemini-2.5-pro", "gemini-3.0-pro-preview", "gemini-2.5-flash", "gemini-3.0-flash", "gemini-2.5-flash-lite",
  "gemini-3.0-flash-lite", "gemma-3-27b-it", "gemma-3-4b-it", "gemini-embedding-001", "gemini-2.5-flash-preview-tts",
  "gemini-2.5-flash-image", "gemini-2.0-flash-live-001", "gemini-robotics-er-1.5", "gemini-2.5-computer-use-preview",
].map((n) => ({ name: `models/${n}`, supportedGenerationMethods: n.includes("embedding") ? ["embedContent"] : ["generateContent"] }));

const reply = (text: string) => ({ choices: [{ message: { content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** A scripted fake Google: model list plus per-model chat replies. */
function fakeGoogle(chat: Record<string, () => Response>, list: unknown = { models: LIST }) {
  const calls: string[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (u.includes("/models")) {
      calls.push("list");
      return list instanceof Response ? list : json(200, list);
    }
    const model = JSON.parse(String(init?.body)).model as string;
    calls.push(model);
    return (chat[model] ?? (() => json(200, reply(`from ${model}`))))();
  }) as typeof fetch;
  return { f, calls };
}
const req = { system: "s", messages: [{ role: "user" as const, content: "hi" }], tools: [] };
const text = (r: { content: Array<{ type: string; text?: string }> }) => r.content.map((c) => c.text ?? "").join("");

describe("ranking", () => {
  const models = parseModels(LIST);
  it("drops embedding, tts, image, live, robotics and computer-use models", () => {
    const all = [...rankModels(models, "best"), ...rankModels(models, "auto")].join(" ");
    expect(all).not.toMatch(/embed|tts|image|live|robotics|computer-use/);
  });
  it("best: newest pro, then flash, then gemma (largest first)", () => {
    expect(rankModels(models, "best").slice(0, 6)).toEqual(["gemini-3.0-pro-preview", "gemini-2.5-pro", "gemini-3.0-flash", "gemini-2.5-flash", "gemma-3-27b-it", "gemma-3-4b-it"]);
  });
  it("auto: newest flash-lite, then flash, then gemma", () => {
    expect(rankModels(models, "auto").slice(0, 5)).toEqual(["gemini-3.0-flash-lite", "gemini-2.5-flash-lite", "gemini-3.0-flash", "gemini-2.5-flash", "gemma-3-27b-it"]);
  });
  it("prefers stable over preview at the same version", () => {
    const m = parseModels([{ name: "models/gemini-3.0-pro-preview" }, { name: "models/gemini-3.0-pro" }]);
    expect(rankModels(m, "best")[0]).toBe("gemini-3.0-pro");
  });
});

describe("GoogleBrain", () => {
  it("lists once, answers from the top model and caches the list", async () => {
    const g = fakeGoogle({});
    const brain = new GoogleBrain(new GooglePool({ apiKey: "k", fetch: g.f }), "auto");
    expect(text(await brain.turn(req))).toBe("from gemini-3.0-flash-lite");
    await brain.turn(req);
    expect(g.calls.filter((c) => c === "list")).toHaveLength(1);
  });
  it("fails over on 429 (honouring Retry-After) and 5xx to the next ranked model", async () => {
    let t = 0;
    const g = fakeGoogle({
      "gemini-3.0-flash-lite": () => json(429, { error: { message: "RESOURCE_EXHAUSTED" } }, { "retry-after": "120" }),
      "gemini-2.5-flash-lite": () => json(503, { error: { message: "overloaded" } }),
    });
    const pool = new GooglePool({ apiKey: "k", fetch: g.f, now: () => t });
    const brain = new GoogleBrain(pool, "auto");
    expect(text(await brain.turn(req))).toBe("from gemini-3.0-flash");
    expect(pool.healthy("gemini-3.0-flash-lite")).toBe(false);
    t = 61_000;
    expect(pool.healthy("gemini-2.5-flash-lite")).toBe(true); // default cooldown 60 s
    expect(pool.healthy("gemini-3.0-flash-lite")).toBe(false); // Retry-After 120 s honoured
  });
  it("treats a geo-block as a failover error and cools the host for an hour", async () => {
    let t = 0;
    const g = fakeGoogle(
      { "gemini-3.0-flash-lite": () => json(400, { error: { message: "User location is not supported for the API use." } }) },
    );
    const pool = new GooglePool({ apiKey: "k", fetch: g.f, now: () => t });
    const brain = new GoogleBrain(pool, "auto");
    await expect(brain.turn(req)).rejects.toThrow(/Google model failed|not available/);
    const calls = g.calls.length;
    await expect(brain.turn(req)).rejects.toThrow(/not available from this location/);
    expect(g.calls.length).toBe(calls); // no further requests while blocked
    t = 3_600_001;
    expect(pool.geoBlocked).toBe(false);
  });
  it("uses the static fallback when the list call fails, and honours pins", async () => {
    const g = fakeGoogle({}, json(500, { error: {} }));
    const brain = new GoogleBrain(new GooglePool({ apiKey: "k", fetch: g.f, fastModel: "gemini-pinned" }), "auto");
    expect(text(await brain.turn(req))).toBe("from gemini-pinned");
    const g2 = fakeGoogle({}, json(500, { error: {} }));
    const b2 = new GoogleBrain(new GooglePool({ apiKey: "k", fetch: g2.f }), "auto");
    expect(text(await b2.turn(req))).toBe("from gemini-flash-lite-latest");
  });
});

describe("config", () => {
  it("no key means no Google provider", () => {
    expect(modelsFromEnv({}).models.some((m) => m.provider === "google")).toBe(false);
    expect(candidatesFrom({ models: [{ provider: "google", tier: "fast" }] }, {})).toHaveLength(0);
  });
  it("a key puts Google first and keeps the existing providers behind it", () => {
    const env = { GEMINI_API_KEY: "k", OMNIROUTE_URL: "http://x/v1" };
    const models = modelsFromEnv(env).models;
    expect(models.slice(0, 3).every((m) => m.provider === "google")).toBe(true);
    expect(models.some((m) => m.provider === "openai")).toBe(true);
    expect(candidatesFrom({ models }, env)[0]!.id).toBe("google/best#strong");
    expect(hasExplicitModelConfig({ GOOGLE_API_KEY: "k" })).toBe(true);
    expect(modelsFromEnv({ GEMINI_API_KEY: "k", ARCHITECT_GOOGLE: "off" }).models.some((m) => m.provider === "google")).toBe(false);
  });
});
