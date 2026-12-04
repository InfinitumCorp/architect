import { describe, expect, it } from "vitest";
import { deepSearch, deepSearchRoute, parsePlan, type SourceFinder } from "../src/deep-search.js";
import type { Chat } from "../src/search/search.mjs";

const finder = (byQuery: Record<string, string[]>): SourceFinder & { asked: string[] } => {
  const asked: string[] = [];
  return {
    asked,
    async ask(q) {
      asked.push(q);
      if (!(q in byQuery)) throw new Error("engine down");
      return { sources: byQuery[q]!.map((url, i) => ({ n: i + 1, title: url, url, snippet: `about ${url}` })) };
    },
  };
};

describe("DeepSearch", () => {
  it("parses a JSON plan, keeps the question first, de-duplicates and caps", () => {
    expect(parsePlan('["a b", "c", "A B", "d", "e"]', "q")).toEqual(["q", "a b", "c", "d"]);
    expect(parsePlan("1. first\n- second\n", "q")).toEqual(["q", "first", "second"]);
  });

  it("runs every planned search, merges sources and answers with citations", async () => {
    const calls: string[] = [];
    const chat: Chat = async (messages) => {
      calls.push(messages[0]!.content);
      return calls.length === 1 ? '["sub one", "sub two"]' : "Both agree [1] and [3]; [9] is bogus.";
    };
    const search = finder({ q: ["https://a.example/x", "https://b.example/"], "sub one": ["https://www.a.example/x/", "https://c.example/"], "sub two": [] });
    const r = await deepSearch({ search, chat, query: "q" });
    expect(r.plan).toEqual(["q", "sub one", "sub two"]);
    expect(search.asked.sort()).toEqual(["q", "sub one", "sub two"]);
    expect(r.sources.map((s) => s.url)).toEqual(["https://a.example/x", "https://b.example/", "https://c.example/"]);
    expect(r.sources.map((s) => s.n)).toEqual([1, 2, 3]);
    expect(r.cited).toEqual([1, 3]);
    expect(r.answer).toContain("[1]");
  });

  it("DeeperSearch runs a second, gap-filling round over what the first found", async () => {
    const prompts: string[] = [];
    const chat: Chat = async (messages) => {
      prompts.push(`${messages[0]!.content}\n${messages[1]!.content}`);
      if (prompts.length === 1) return '["sub one"]';
      if (prompts.length === 2) return '["sub one", "gap fill", "q"]'; // repeats are dropped
      return "Answer [1][3].";
    };
    const search = finder({ q: ["https://a.example/"], "sub one": ["https://b.example/"], "gap fill": ["https://c.example/", "https://a.example"] });
    const r = await deepSearch({ search, chat, query: "q", deeper: true });
    expect(r.rounds).toBe(2);
    expect(r.plan).toEqual(["q", "sub one", "gap fill"]);
    expect(search.asked.filter((x) => x === "sub one")).toHaveLength(1);
    expect(r.steps).toContainEqual({ query: "gap fill", found: 2, round: 2 });
    expect(r.sources.map((s) => s.url)).toEqual(["https://a.example/", "https://b.example/", "https://c.example/"]);
    expect(prompts[1]).toContain("biggest gaps");
    expect(prompts[1]).toContain("about https://b.example/"); // the follow-up planner sees the sources
    expect(r.cited).toEqual([1, 3]);
  });

  it("DeeperSearch stops after one round when nothing is missing or there is no model", async () => {
    let n = 0;
    const chat: Chat = async () => (++n === 1 ? "[]" : n === 2 ? "[]" : "Done [1].");
    const r = await deepSearch({ search: finder({ q: ["https://a.example/"] }), chat, query: "q", deeper: true });
    expect(r.rounds).toBe(1);
    const r2 = await deepSearch({ search: finder({ q: ["https://a.example/"] }), chat: null, query: "q", deeper: true });
    expect(r2.rounds).toBe(1);
  });

  it("DeeperSearch counts twice against the per-minute limit", async () => {
    const route = deepSearchRoute({}, { perMinute: 2, search: finder({ hi: ["https://a.example/"] }), chat: null });
    const post = (body: unknown) => new Request("http://x/v1/search/deep", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await route(post({ query: "hi", deeper: true })))!.status).toBe(200);
    expect((await route(post({ query: "hi" })))!.status).toBe(429);
  });

  it("works without an answer model and reports failed sub-searches", async () => {
    const r = await deepSearch({ search: finder({ q: ["https://a.example/"] }), chat: null, query: "q" });
    expect(r).toMatchObject({ plan: ["q"], answer: null, sources: [{ n: 1, url: "https://a.example/" }] });
    const chat: Chat = async () => '["broken"]';
    const r2 = await deepSearch({ search: finder({ q: [] }), chat, query: "q" });
    expect(r2.steps).toContainEqual({ query: "broken", found: 0, error: "engine down" });
    await expect(deepSearch({ search: finder({}), chat: null, query: "q" })).rejects.toThrow(/unavailable/);
  });

  it("serves POST /v1/search/deep with validation and a rate limit", async () => {
    const route = deepSearchRoute({}, { perMinute: 1, search: finder({ hi: ["https://a.example/"] }), chat: null });
    const post = (body: unknown) => new Request("http://x/v1/search/deep", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect(await route(new Request("http://x/v1/search"))).toBeNull();
    expect((await route(new Request("http://x/v1/search/deep")))!.status).toBe(405);
    expect((await route(post({})))!.status).toBe(400);
    const ok = await route(post({ query: "hi" }));
    expect(ok!.status).toBe(200);
    expect(((await ok!.json()) as { sources: unknown[] }).sources).toHaveLength(1);
    expect((await route(post({ query: "hi" })))!.status).toBe(429);
    expect((await deepSearchRoute({}, { search: null, chat: null })(post({ query: "hi" })))!.status).toBe(503);
  });
});
