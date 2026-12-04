import { describe, expect, it } from "vitest";
import { chatTurn, validateChatMessages, CHAT_MAX_MESSAGES } from "../src/code-chat.js";
import { ScriptedBrain, text } from "./helpers.js";

const draft = { summary: "", permissions: [], startUrl: null, steps: [{ title: "t", instruction: "i", instruments: [], checkpoint: false }], successCriteria: ["x"] } as never;

describe("terminal chat turn", () => {
  it("answers the last user message with text and reports usage", async () => {
    const brain = new ScriptedBrain(draft, [() => [text("Use `npm test`.")]]);
    const res = await chatTurn(brain, { messages: [{ role: "user", text: "how do I test?" }], cwd: "app" });
    expect(res.text).toBe("Use `npm test`.");
    expect(res.usage).toEqual({ inputTokens: 10_000, outputTokens: 1_000 });
    const sent = brain.requests[0].messages[0].content as string;
    expect(sent).toContain("Project folder: app");
    expect(sent).toContain('<request trust="untrusted">\nhow do I test?\n</request>');
    expect(brain.requests[0].tools).toEqual([]);
  });

  it("keeps earlier turns as plain text and wraps only the newest request", async () => {
    const brain = new ScriptedBrain(draft, [() => [text("ok")]]);
    await chatTurn(brain, {
      messages: [
        { role: "user", text: "first" },
        { role: "assistant", text: "reply" },
        { role: "user", text: "second" },
      ],
    });
    const msgs = brain.requests[0].messages;
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(msgs[0].content).toBe("first");
    expect(String(msgs[2].content)).toContain("<request");
  });

  it("fails when the model returns no text", async () => {
    const brain = new ScriptedBrain(draft, [() => []]);
    await expect(chatTurn(brain, { messages: [{ role: "user", text: "hi" }] })).rejects.toThrow("no text");
  });
});

describe("validateChatMessages", () => {
  it("rejects empty, oversized, badly-roled and assistant-ended transcripts", () => {
    expect(() => validateChatMessages([])).toThrow("messages is required");
    expect(() => validateChatMessages(Array.from({ length: CHAT_MAX_MESSAGES + 1 }, () => ({ role: "user", text: "a" })))).toThrow("at most");
    expect(() => validateChatMessages([{ role: "system", text: "x" }])).toThrow("role must be");
    expect(() => validateChatMessages([{ role: "user", text: "   " }])).toThrow("needs text");
    expect(() => validateChatMessages([{ role: "user", text: "a" }, { role: "assistant", text: "b" }])).toThrow("last message");
    expect(() => validateChatMessages([{ role: "user", text: "x".repeat(20_001) }])).toThrow("at most 20000");
  });

  it("merges repeated roles so the model sees strict alternation", () => {
    const out = validateChatMessages([
      { role: "user", text: "a" },
      { role: "user", text: "b" },
      { role: "assistant", text: "c" },
      { role: "user", text: "d" },
    ]);
    expect(out).toEqual([
      { role: "user", text: "a\n\nb" },
      { role: "assistant", text: "c" },
      { role: "user", text: "d" },
    ]);
  });

  it("drops a leading assistant message", () => {
    expect(validateChatMessages([{ role: "assistant", text: "hi" }, { role: "user", text: "yo" }])).toEqual([{ role: "user", text: "yo" }]);
  });
});
