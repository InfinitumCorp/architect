import { describe, expect, it } from "vitest";
import { candidatesFrom, hasExplicitModelConfig, modelsFromEnv } from "../src/brains/config.js";
import { GoogleBrain, GooglePool, ThoughtStripper, parseModels, rankModels, stripThought } from "../src/brains/google.js";

const JUNK = [
  "gemini-3-pro-image", "gemini-3.1-flash-tts", "nano-banana-pro", "lyria-3-pro", "gemini-omni-flash", "gemini-3-flash-transcribe",
  "gemini-robotics-er-1.5", "gemini-2.5-computer-use-preview", "gemini-antigravity-1", "deep-research-pro", "gemini-3-pro-customtools",
  "gemini-embedding-001", "gemini-2.0-flash-live-001", "gemini-3-native-audio",
];
const GOOD = [
  "gemini-4-hydrogen", "gemini-4-neon", "gemini-3.8-flash", "gemini-3.5-flash", "gemini-3.1-pro-preview", "gemini-3.5-flash-lite",
  "gemma-4-31b-it", "gemma-4-26b-a4b-it",
];
const LIST = [...GOOD, ...JUNK].map((n) => ({ name: `models/${n}`, supportedGenerationMethods: n.includes("embedding") ? ["embedContent"] : ["generateContent"] }));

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
  it("never picks tts, image, nano-banana, lyria, omni, transcribe, robotics, computer-use, antigravity, deep-research, customtools, embedding, live or audio", () => {
    const all = [...rankModels(models, "best"), ...rankModels(models, "auto")].join(" ");
    expect(all).not.toMatch(/tts|image|nano-banana|lyria|omni|transcribe|robotics|computer-use|antigravity|deep-research|customtools|embed|live|audio/);
  });
  it("best: gemini-4, Flash, Pro, gemma-4-31b, Flash-Lite, gemma-4-26b", () => {
    expect(rankModels(models, "best")).toEqual([
      "gemini-4-hydrogen", "gemini-4-neon", "gemini-3.8-flash", "gemini-3.5-flash", "gemini-flash-latest", "gemini-3.1-pro-preview",
      "gemini-pro-latest", "gemma-4-31b-it", "gemini-3.5-flash-lite", "gemini-flash-lite-latest", "gemma-4-26b-a4b-it",
    ]);
  });
  it("auto: Flash-Lite, flash-lite-latest, gemma-4-26b, gemma-4-31b, then Flash", () => {
    expect(rankModels(models, "auto")).toEqual([
      "gemini-3.5-flash-lite", "gemini-flash-lite-latest", "gemma-4-26b-a4b-it", "gemma-4-31b-it", "gemini-3.8-flash", "gemini-3.5-flash", "gemini-flash-latest",
    ]);
  });
  it("prefers stable over preview at the same version", () => {
    const m = parseModels([{ name: "models/gemini-3.0-pro-preview" }, { name: "models/gemini-3.0-pro" }]);
    expect(rankModels(m, "best").filter((x) => /pro/.test(x))[0]).toBe("gemini-3.0-pro");
  });
});

describe("GoogleBrain", () => {
  it("lists once, answers from the top model and caches the list", async () => {
    const g = fakeGoogle({});
    const brain = new GoogleBrain(new GooglePool({ apiKey: "k", fetch: g.f }), "auto");
    expect(text(await brain.turn(req))).toBe("from gemini-3.5-flash-lite");
    await brain.turn(req);
    expect(g.calls.filter((c) => c === "list")).toHaveLength(1);
  });
  it("fails over on 429 (honouring Retry-After) and 5xx to the next ranked model", async () => {
    let t = 0;
    const g = fakeGoogle({
      "gemini-3.5-flash-lite": () => json(429, { error: { message: "RESOURCE_EXHAUSTED" } }, { "retry-after": "120" }),
      "gemini-flash-lite-latest": () => json(503, { error: { message: "overloaded" } }),
    });
    const pool = new GooglePool({ apiKey: "k", fetch: g.f, now: () => t });
    const brain = new GoogleBrain(pool, "auto");
    expect(text(await brain.turn(req))).toBe("from gemma-4-26b-a4b-it");
    expect(pool.healthy("gemini-3.5-flash-lite")).toBe(false);
    t = 61_000;
    expect(pool.healthy("gemini-flash-lite-latest")).toBe(true); // default cooldown 60 s
    expect(pool.healthy("gemini-3.5-flash-lite")).toBe(false); // Retry-After 120 s honoured
  });
  it("treats a geo-block as a failover error and cools the host for an hour", async () => {
    let t = 0;
    const g = fakeGoogle(
      { "gemini-3.5-flash-lite": () => json(400, { error: { message: "User location is not supported for the API use." } }) },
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

describe("live-test behaviour", () => {
  const quota0 = () => json(429, { error: { message: "Quota exceeded: limit: 0, check your plan and billing details" } });
  it("cools a zero-quota 429 model for 24 hours and moves on", async () => {
    let t = 0;
    const g = fakeGoogle({ "gemini-3.1-pro-preview": quota0 });
    const pool = new GooglePool({ apiKey: "k", fetch: g.f, now: () => t, smartModel: "gemini-3.1-pro-preview" });
    expect(text(await new GoogleBrain(pool, "best").turn(req))).toBe("from gemini-4-hydrogen");
    t = 23 * 3_600_000;
    expect(pool.healthy("gemini-3.1-pro-preview")).toBe(false);
    t = 24 * 3_600_000 + 1;
    expect(pool.healthy("gemini-3.1-pro-preview")).toBe(true);
  });
  it("a 503 high-demand answer cools ~60 s and fails over", async () => {
    let t = 0;
    const g = fakeGoogle({ "gemini-4-hydrogen": () => json(503, { error: { message: "This model is currently experiencing high demand" } }) });
    const pool = new GooglePool({ apiKey: "k", fetch: g.f, now: () => t });
    expect(text(await new GoogleBrain(pool, "best").turn(req))).toBe("from gemini-4-neon");
    t = 59_000;
    expect(pool.healthy("gemini-4-hydrogen")).toBe(false);
    t = 61_000;
    expect(pool.healthy("gemini-4-hydrogen")).toBe(true);
  });
  it("strips a leading thought block from Gemma replies", async () => {
    const g = fakeGoogle({ "gemma-4-26b-a4b-it": () => json(200, reply("<thought>hmm plan</thought> Hello")) });
    const pool = new GooglePool({ apiKey: "k", fetch: g.f, smartModel: "gemma-4-26b-a4b-it", fastModel: "gemma-4-26b-a4b-it" });
    expect(text(await new GoogleBrain(pool, "auto").turn(req))).toBe("Hello");
    expect(stripThought("<think>x</think> Hi")).toBe("Hi");
    expect(stripThought("no tags <thought>keep</thought>")).toBe("no tags <thought>keep</thought>");
  });
  it("strips thoughts across streamed chunks", () => {
    const s = new ThoughtStripper();
    const out = ["<tho", "ught>deep ", "thought</thou", "ght>An", "swer"].map((c) => s.push(c)).join("") + s.end();
    expect(out).toBe("Answer");
    const plain = new ThoughtStripper();
    expect(plain.push("Hel") + plain.push("lo") + plain.end()).toBe("Hello");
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
