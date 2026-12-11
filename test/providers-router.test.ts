import { describe, expect, it } from "vitest";
import { brainFromEnv } from "../src/brains/config.js";
import { customCandidates } from "../src/brains/providers.js";
import { RouterBrain } from "../src/brains/router.js";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const oai = (text: string) => ({ model: "m", choices: [{ message: { content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
const req = { system: "s", messages: [{ role: "user" as const, content: "hi" }], tools: [] };
const text = (r: { content: Array<{ type: string; text?: string }> }) => r.content.map((c) => c.text ?? "").join("");
const entry = (name: string, priority: number, extra = {}) => ({ name, kind: "openai", baseUrl: `https://${name}.test/v1`, smart: ["big"], fast: ["small"], priority, ...extra });

describe("custom providers in the router", () => {
  it("orders by priority, then falls over to the next provider when one fails", async () => {
    const hits: string[] = [];
    const f = (async (u: string) => {
      hits.push(new URL(u).host);
      return u.includes("first.test") ? json(503, { error: { message: "down" } }) : json(200, oai(`from ${new URL(u).host}`));
    }) as unknown as typeof fetch;
    const env = { AI_PROVIDERS_JSON: JSON.stringify([entry("second", 40), entry("first", 20)]) };
    const cands = customCandidates(env, () => {}, f);
    const router = new RouterBrain(cands, { retryDelaysMs: [] });
    expect(router.order("strong")[0]!.id).toBe("first#strong");
    expect(text(await router.turn(req))).toBe("from second.test");
    expect(hits).toEqual(["first.test", "second.test"]);
  });
  it("sits after Google (10) and before the built-in providers", () => {
    const env = { GEMINI_API_KEY: "g", OMNIROUTE_URL: "http://x/v1", AI_PROVIDERS_JSON: JSON.stringify([entry("mine", 20)]) };
    const ids = (brainFromEnv(env, "/nonexistent") as RouterBrain).order("strong").map((c) => c.id);
    expect(ids.indexOf("google/best#strong")).toBeLessThan(ids.indexOf("mine#strong"));
    expect(ids.indexOf("mine#strong")).toBeLessThan(ids.findIndex((i) => i.startsWith("omniroute/")));
  });
  it("auto discovers models via GET /models and skips non-chat ids; a bad entry only warns", async () => {
    const warns: string[] = [];
    const f = (async (u: string) =>
      u.endsWith("/models") ? json(200, { data: [{ id: "text-embedding-3" }, { id: "big-model" }, { id: "tiny-mini" }] }) : json(200, oai("ok"))) as unknown as typeof fetch;
    const env = { K: "k", AI_PROVIDERS_JSON: JSON.stringify([{ name: "a", kind: "openai", baseUrl: "https://a.test/v1", apiKeyEnv: "K", smart: "auto", fast: "auto" }, { name: "bad", kind: "zzz" }]) };
    const cands = customCandidates(env, (m) => warns.push(m), f);
    expect(warns).toHaveLength(1);
    expect(text(await cands.find((c) => c.tier === "fast")!.brain.turn(req))).toBe("ok");
    expect(cands.find((c) => c.tier === "fast")!.brain.model).toBe("tiny-mini");
  });
  it("a provider whose key env var is empty is left out", () => {
    const env = { AI_PROVIDERS_JSON: JSON.stringify([entry("nokey", 20, { apiKeyEnv: "MISSING_KEY" })]) };
    expect(customCandidates(env, () => {})).toHaveLength(0);
  });
});
