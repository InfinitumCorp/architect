import { describe, expect, it } from "vitest";
import { AnthropicBrain, EffortBrain } from "../src/brain.js";
import type { TurnRequest } from "../src/brain.js";
import { text } from "./helpers.js";

/** A fake SDK client: beta.messages.create (one-shot) and beta.messages.stream (text events, then finalMessage). */
function fakeClient(pieces: string[]) {
  const calls: { create: unknown[]; stream: unknown[] } = { create: [], stream: [] };
  const final = {
    content: [text(pieces.join(""))],
    stop_reason: "end_turn",
    usage: { input_tokens: 12, output_tokens: 3, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  };
  const client = {
    beta: {
      messages: {
        create: async (params: unknown) => {
          calls.create.push(params);
          return final;
        },
        stream: (params: unknown) => {
          calls.stream.push(params);
          const handlers: Array<(d: string) => void> = [];
          return {
            on(event: string, cb: (d: string) => void) {
              if (event === "text") handlers.push(cb);
            },
            finalMessage: async () => {
              for (const p of pieces) for (const h of handlers) h(p);
              return final;
            },
          };
        },
      },
    },
  };
  return { client, calls };
}

const req: TurnRequest = { system: "sys", tools: [], messages: [{ role: "user", content: "hi" }] } as TurnRequest;

describe("AnthropicBrain.streamTurn", () => {
  it("hands each text delta to the callback and returns the same result as turn()", async () => {
    const { client, calls } = fakeClient(["Hel", "lo"]);
    const brain = new AnthropicBrain({ client: client as never, model: "claude-test", fallbacks: false });
    const deltas: string[] = [];
    const streamed = await brain.streamTurn(req, (d) => deltas.push(d));
    expect(deltas).toEqual(["Hel", "lo"]);
    expect(streamed.stop_reason).toBe("end_turn");
    expect(streamed.usage).toEqual({ inputTokens: 12, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0 });

    await brain.turn(req);
    // Both paths send the same request parameters.
    expect(calls.stream[0]).toEqual(calls.create[0]);
  });

  it("forwards streamTurn through EffortBrain with its effort", async () => {
    const { client, calls } = fakeClient(["ok"]);
    const brain = new EffortBrain(new AnthropicBrain({ client: client as never, model: "claude-test", fallbacks: false }), "low");
    const deltas: string[] = [];
    await brain.streamTurn!(req, (d) => deltas.push(d));
    expect(deltas).toEqual(["ok"]);
    expect((calls.stream[0] as { output_config: { effort: string } }).output_config.effort).toBe("low");
  });
});
