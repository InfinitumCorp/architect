import { describe, expect, it } from "vitest";
import { htmlToText } from "../src/mentions.js";
import { DEFAULT_POLICY, evaluateCommand } from "../src/sandbox/execpolicy.js";

describe("inherited Object.prototype names are not table hits", () => {
  it("leaves unknown entities such as &constructor; untouched", () => {
    expect(htmlToText("<p>a &constructor; b &amp; c &__proto__;</p>")).toBe("a &constructor; b & c &__proto__;");
  });
  it("evaluates proto-named commands without throwing", () => {
    for (const cmd of ["constructor", "toString x", "__proto__ run", "hasOwnProperty -a"]) {
      expect(() => evaluateCommand(cmd, DEFAULT_POLICY, "linux")).not.toThrow();
    }
  });
});

describe("image media type validation", () => {
  it("rejects inherited Object.prototype names as media types", async () => {
    const { validImages } = await import("../src/architect.js");
    for (const mediaType of ["constructor", "__proto__", "toString"]) {
      expect(() => validImages([{ mediaType, base64: "AAAA" }])).toThrow(/use PNG/);
    }
    expect(validImages([{ mediaType: "image/png", base64: "AAAA" }])).toHaveLength(1);
  });
});

describe("price lookup", () => {
  it("falls back to default pricing for inherited Object.prototype model names", async () => {
    const { priceFor, costOf } = await import("../src/usage.js");
    for (const model of ["constructor", "__proto__", "toString"]) {
      expect(priceFor(model)).toEqual(priceFor("claude-opus-5-5"));
      expect(() => costOf({ inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, model)).not.toThrow();
    }
  });
});

describe("provider config vendor lookup", () => {
  it("treats inherited Object.prototype vendor names as unknown", async () => {
    const { Config } = await import("../src/skydive/providers/config.js");
    const cfg = new Config({ env: {} });
    for (const vendor of ["constructor", "__proto__", "toString"]) {
      expect(cfg.apiKey(vendor)).toBeNull();
      expect(cfg.apiKeySource(vendor)).toBeNull();
      expect(cfg.baseUrlUnchecked(vendor)).toBe("");
    }
  });
});

describe("openai finish_reason mapping", () => {
  it("maps inherited Object.prototype finish reasons to end_turn", async () => {
    const { OpenAICompatBrain } = await import("../src/brains/openai.js");
    for (const reason of ["constructor", "__proto__", "toString"]) {
      const f = (async () =>
        new Response(JSON.stringify({ model: "m", choices: [{ message: { content: "hi" }, finish_reason: reason }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch;
      const b = new OpenAICompatBrain({ baseUrl: "http://x/v1", model: "m", fetch: f });
      const r = await b.turn({ system: "s", messages: [{ role: "user", content: "hi" }], tools: [] });
      expect(r.stop_reason).toBe("end_turn");
    }
  });
});

describe("table lookups guarded by input validation", () => {
  it("rejects inherited Object.prototype names as language codes", async () => {
    const { languageName } = await import("../src/skydive/prompt.js");
    for (const code of ["constructor", "toString", "__proto__"]) {
      expect(() => languageName(code)).toThrow(/unknown language/);
    }
    expect(languageName("pt-BR")).toBe("Portuguese");
  });

  it("ignores lowercase prototype-named .env keys without throwing", async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { loadFolderEnv } = await import("../src/folder-env.js");
    const dir = mkdtempSync(join(tmpdir(), "proto-env-"));
    try {
      writeFileSync(join(dir, ".env"), "constructor=x\ntoString=y\n");
      const env: NodeJS.ProcessEnv = {};
      expect(loadFolderEnv(dir, env).sort()).toEqual(["constructor", "toString"]);
      expect(Object.keys(env)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("maps instrument aliases but ignores inherited prototype names", async () => {
    const { stepInstruments } = await import("../src/architect.js");
    const installed = new Set(["workspace", "repo"]);
    expect(stepInstruments(["Shell", "git"], installed)).toEqual(["workspace", "repo"]);
    expect(stepInstruments(["constructor", "__proto__", "toString"], installed)).toEqual(["workspace"]);
  });
});
