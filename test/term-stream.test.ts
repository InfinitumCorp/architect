import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain JavaScript module outside src/
import { parseSse, eventJson, readSse } from "../web/term/term-stream.js";

describe("terminal server-sent events", () => {
  it("parses complete events and keeps the unfinished tail", () => {
    const { events, rest } = parseSse('event: delta\ndata: {"text":"Hel"}\n\nevent: delta\ndata: {"text":"lo"}\n\nevent: do');
    expect(events).toEqual([
      { event: "delta", data: '{"text":"Hel"}' },
      { event: "delta", data: '{"text":"lo"}' },
    ]);
    expect(rest).toBe("event: do");
  });

  it("joins multi-line data, skips comments, and defaults the event name", () => {
    const { events } = parseSse(": keep-alive\n\ndata: a\ndata: b\n\n");
    expect(events).toEqual([{ event: "message", data: "a\nb" }]);
  });

  it("accepts CRLF line endings and a space-free field value", () => {
    const { events } = parseSse("event:done\r\ndata:{\"ok\":true}\r\n\r\n");
    expect(events).toEqual([{ event: "done", data: '{"ok":true}' }]);
  });

  it("returns null for payloads that are not JSON objects", () => {
    expect(eventJson({ event: "x", data: "not json" })).toBeNull();
    expect(eventJson({ event: "x", data: "3" })).toBeNull();
    expect(eventJson({ event: "x", data: '{"text":"ok"}' })).toEqual({ text: "ok" });
  });

  it("reads a response body in pieces, even when an event is split across chunks", async () => {
    const chunks = ['event: delta\nda', 'ta: {"text":"Hi"}\n', "\nevent: done\ndata: {\"text\":\"Hi\"}\n\n"];
    const body = new ReadableStream({
      start(controller) {
        for (const c of chunks) controller.enqueue(new TextEncoder().encode(c));
        controller.close();
      },
    });
    const seen: Array<{ event: string; data: string }> = [];
    await readSse(new Response(body), (ev: { event: string; data: string }) => seen.push(ev));
    expect(seen.map((e) => e.event)).toEqual(["delta", "done"]);
    expect(eventJson(seen[0])).toEqual({ text: "Hi" });
  });

  it("stops reading when the callback throws", async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("event: error\ndata: {\"message\":\"boom\"}\n\n"));
        controller.close();
      },
    });
    await expect(
      readSse(new Response(body), (ev: { event: string; data: string }) => {
        throw new Error(String(eventJson(ev)?.message));
      }),
    ).rejects.toThrow("boom");
  });
});
