import { describe, expect, it } from "vitest";
import { readCapped } from "../src/instruments/http.js";

describe("http response bodies", () => {
  it("stop reading at the cap and close an endless stream", async () => {
    let cancelled = false;
    const chunk = new TextEncoder().encode("x".repeat(64 * 1024));
    const endless = new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    const { text, cut } = await readCapped(new Response(endless), 200_000);
    expect(cut).toBe(true);
    expect(text.length).toBe(200_000);
    expect(cancelled).toBe(true);
  });

  it("never splits a character at the cap", async () => {
    const { text } = await readCapped(new Response("aé"), 2); // "é" is two bytes
    expect(text).toBe("a");
    expect((await readCapped(new Response("привет"))).text).toBe("привет");
  });
});
