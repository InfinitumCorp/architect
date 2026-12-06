import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  LOCAL_PORTS,
  cachePath,
  detectFromEnv,
  detectLocal,
  detectProviders,
  readDetectedCacheSync,
  reportToProviderEntries,
  writeDetectedCacheSync,
} from "../src/brains/detect.js";
import { autoDetectCandidates, brainFromEnv } from "../src/brains/config.js";
import { RouterBrain } from "../src/brains/router.js";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const oai = (text: string) => ({ model: "m", choices: [{ message: { content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } });

function fakeFetch(routes: Record<string, unknown>, hits: Array<{ url: string; body?: string }> = []): typeof fetch {
  return (async (url: string, init?: { method?: string; body?: string }) => {
    hits.push({ url, body: init?.body });
    for (const [pattern, response] of Object.entries(routes)) {
      if (new RegExp(pattern).test(url)) return response as Response;
    }
    throw new Error(`no route for ${url}`);
  }) as unknown as typeof fetch;
}

describe("LLM harness AutoDetect", () => {
  it("finds a self-hosted harness on loopback, probes it once with one token, and records models", async () => {
    const hits: Array<{ url: string; body?: string }> = [];
    const f = fakeFetch(
      {
        "11434/v1/models$": json(200, { data: [{ id: "qwen3:32b" }, { id: "nomic-embed-text" }] }),
        "11434/v1/chat/completions$": json(200, oai("pong")),
      },
      hits,
    );
    const found = await detectLocal(f, ["127.0.0.1"], [11434]);
    expect(found).toHaveLength(1);
    expect(found[0]!.name).toBe("ollama");
    expect(found[0]!.models).toEqual(["qwen3:32b"]); // embeddings never listed as chat models
    expect(found[0]!.responded).toBe(true);
    const chat = hits.find((h) => h.url.includes("chat/completions"))!;
    expect(JSON.parse(chat.body!)).toMatchObject({ max_tokens: 1 });
  });

  it("falls back to Ollama /api/tags when /v1/models is silent, and stays silent on dead ports", async () => {
    let tagsHit = false;
    const f = (async (url: string) => {
      if (/11434\/v1\/models/.test(url)) throw new Error("404");
      if (/11434\/api\/tags/.test(url)) {
        tagsHit = true;
        return json(200, { models: [{ name: "llama4" }] });
      }
      if (/11434\/v1\/chat/.test(url)) return json(200, oai("ok"));
      throw new Error("no route");
    }) as unknown as typeof fetch;
    const found = await detectLocal(f, ["127.0.0.1"], [11434]);
    expect(tagsHit).toBe(true);
    expect(found[0]!.models).toEqual(["llama4"]);

    const dead = (async () => {
      throw new Error("connection refused");
    }) as unknown as typeof fetch;
    expect(await detectLocal(dead, ["127.0.0.1"], [...LOCAL_PORTS])).toHaveLength(0);
  });

  it("detects cloud keys from the environment, never echo-ing secrets, and marks first-class providers as notes", async () => {
    const f = fakeFetch({
      "api.groq.com/openai/v1/models$": json(200, { data: [{ id: "gpt-oss-120b" }, { id: "qwen/qwen3-32b" }] }),
      "api.groq.com/openai/v1/chat/completions$": json(200, oai("ok")),
    });
    const env = { GROQ_API_KEY: "sk-test", ANTHROPIC_API_KEY: "sk-ant-test", GEMINI_API_KEY: "AIzaTest" };
    const cloud = await detectFromEnv(env, f);
    const groq = cloud.find((d) => d.name === "groq")!;
    expect(groq.listed).toBe(true);
    expect(groq.apiKeyEnv).toBe("GROQ_API_KEY");
    expect(JSON.stringify(cloud)).not.toContain("sk-test"); // the secret value never enters the report
    expect(cloud.find((d) => d.name === "anthropic")!.note).toContain("ARCHITECT_BRAIN=anthropic");
    expect(cloud.find((d) => d.name === "google")!.note).toBeTruthy();
  });

  it("deduplicates and produces router-ready provider entries behind explicit config", async () => {
    const f = fakeFetch({
      "11434/v1/models$": json(200, { data: [{ id: "big-model" }, { id: "tiny-mini" }, { id: "whisper-1" }] }),
      "11434/v1/chat/completions$": json(200, oai("ok")),
      "1234/v1/models$": json(200, { data: [{ id: "lm-model" }] }),
      "1234/v1/chat/completions$": json(200, oai("ok")),
      "8080/v1/models$": json(200, { data: [{ id: "dup-host" }] }), // different port, so kept
      "8080/v1/chat/completions$": json(200, oai("ok")),
      "8000/v1/models$": json(200, { data: [{ id: "x" }] }),
      "8000/v1/chat/completions$": json(200, oai("ok")),
    });
    const report = await detectProviders({}, f);
    expect(report.found.map((d) => d.name)).toEqual(["ollama", "lmstudio", "llamacpp-8080", "vllm-8000"]);
    const entries = reportToProviderEntries(report);
    expect(entries.map((e) => e.name)).toContain("auto/ollama");
    const ollamaEntry = entries.find((e) => e.name === "auto/ollama")!;
    expect(ollamaEntry.priority).toBe(40);
    expect((ollamaEntry as { smart?: string[] }).smart).toEqual(["big-model"]);
    expect((ollamaEntry as { fast?: string[] }).fast).toEqual(["tiny-mini"]);
  });

  it("caches adopted detections and lets them join the router behind configured sources", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "architect-detect-"));
    try {
      expect(readDetectedCacheSync(dir)).toBeUndefined();
      const stored = writeDetectedCacheSync(dir, [
        { name: "auto/local-9", kind: "openai", baseUrl: "https://nine.test/v1", smart: ["big"], fast: ["small"], priority: 40, cost: 0 },
      ]);
      expect(cachePath(dir).endsWith("detected-models.json")).toBe(true);
      const read = readDetectedCacheSync(dir)!;
      expect(read.stale).toBe(false);
      expect(read.entries).toEqual(stored.entries);

      const cands = autoDetectCandidates(dir, {});
      expect(cands.map((c) => c.id)).toEqual(["auto/local-9#strong", "auto/local-9#balanced", "auto/local-9#fast"]);
      // The off switch silences adoption entirely.
      expect(autoDetectCandidates(dir, { ARCHITECT_AUTODETECT: "off" })).toHaveLength(0);

      // And they land after every explicitly configured model in the routing order.
      const env = { OMNIROUTE_URL: "http://omni.test/v1" };
      const router = brainFromEnv(env, "/nonexistent", dir) as RouterBrain;
      const ids = router.candidates.map((c) => c.id);
      expect(ids.indexOf("auto/local-9#strong")).toBeGreaterThan(ids.findIndex((i) => i.startsWith("omniroute/")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
