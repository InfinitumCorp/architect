import { describe, expect, it } from "vitest";
import { Architect, THINK } from "../src/architect.js";
import { EffortBrain, type Brain, type TurnRequest } from "../src/brain.js";
import { OpenAICompatBrain, reasoningEffort } from "../src/brains/openai.js";
import { RouterBrain } from "../src/brains/router.js";

const req: TurnRequest = { system: "s", messages: [{ role: "user", content: "go" }], tools: [] };

function recorder(model: string, seen: TurnRequest[]): Brain {
  return {
    model,
    async compose() {
      throw new Error("not used");
    },
    async turn(r) {
      seen.push(r);
      return { content: [], stop_reason: "end_turn" };
    },
  };
}

describe("Think mode (Grok's Think)", () => {
  it("asks the inner brain for the effort on every turn, keeping a turn's own effort", async () => {
    const seen: TurnRequest[] = [];
    const b = new EffortBrain(recorder("m", seen), "max");
    expect(b.model).toBe("m");
    await b.turn(req);
    await b.turn({ ...req, effort: "low" });
    expect(seen.map((r) => r.effort)).toEqual(["max", "low"]);
  });

  it("is offered after Auto and the tiers, and runs the strong tier at max effort", async () => {
    const seen: TurnRequest[] = [];
    const router = new RouterBrain([
      { id: "local/fast", tier: "fast", brain: recorder("fast-model", []) },
      { id: "local/strong", tier: "strong", brain: recorder("strong-model", seen) },
    ]);
    const a = new Architect({ brain: router, instruments: [] });
    const ids = a.models().options.map((o) => o.id);
    expect(ids).toEqual(["auto", "fast", "strong", THINK, "local/fast", "local/strong"]);
    const brain = (a as unknown as { brainFor(c?: string): Brain }).brainFor(THINK);
    expect(brain).toBeInstanceOf(EffortBrain);
    await brain.turn(req);
    expect(seen).toHaveLength(1);
    expect(seen[0].effort).toBe("max");
  });

  it("is offered beside a single configured model", () => {
    const a = new Architect({ brain: recorder("only", []), instruments: [] });
    expect(a.models().options.map((o) => o.id)).toEqual(["auto", THINK]);
  });

  it("maps effort onto OpenAI's reasoning_effort scale", () => {
    expect(reasoningEffort("low")).toBe("low");
    expect(reasoningEffort("medium")).toBe("medium");
    expect(reasoningEffort("xhigh")).toBe("high");
    expect(reasoningEffort("max")).toBe("high");
  });

  it("sends reasoning_effort, and stops sending it after an endpoint refuses it", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const ok = { choices: [{ message: { role: "assistant", content: "done" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
    const f = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      bodies.push(body);
      if ("reasoning_effort" in body) return new Response(JSON.stringify({ error: { message: "Unrecognized parameter: reasoning_effort" } }), { status: 400 });
      return new Response(JSON.stringify(ok), { status: 200 });
    }) as unknown as typeof fetch;
    const brain = new OpenAICompatBrain({ baseUrl: "http://localhost:20128/v1", model: "auto/best-coding", fetch: f });
    await brain.turn({ ...req, effort: "max" });
    await brain.turn({ ...req, effort: "max" });
    expect(bodies.map((b) => b.reasoning_effort)).toEqual(["high", undefined, undefined]);
  });

  it("sends no reasoning_effort when no effort is asked for", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const f = (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] }), { status: 200 });
    }) as unknown as typeof fetch;
    await new OpenAICompatBrain({ baseUrl: "http://x/v1", model: "m", fetch: f }).turn(req);
    expect(bodies[0]).not.toHaveProperty("reasoning_effort");
  });
});
