import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpInstrument } from "../src/instruments/http.js";
import type { ToolContext } from "../src/instruments/types.js";
import { readCapped } from "../src/read-capped.js";

/** A body that never ends, and a record of whether the reader gave up on it. */
function endless(chunk: number) {
  const state = { pulled: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      state.pulled += chunk;
      controller.enqueue(new Uint8Array(chunk).fill(97));
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { body, state };
}

describe("readCapped", () => {
  it("returns a short body whole", async () => {
    const { bytes, truncated } = await readCapped(new Response("hello"), 5);
    expect(new TextDecoder().decode(bytes)).toBe("hello");
    expect(truncated).toBe(false);
  });

  it("stops an endless body at the limit and cancels it", async () => {
    const { body, state } = endless(1000);
    const { bytes, truncated } = await readCapped(new Response(body), 2500);
    expect(bytes.length).toBe(2500);
    expect(truncated).toBe(true);
    expect(state.cancelled).toBe(true);
    expect(state.pulled).toBeLessThan(10_000);
  });

  it("does not flag a body of exactly the limit as truncated", async () => {
    const { bytes, truncated } = await readCapped(new Response("hello"), 5);
    expect(bytes.length).toBe(5);
    expect(truncated).toBe(false);
  });

  it("cuts mid-chunk when a later chunk crosses the limit", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode("abc"));
        c.enqueue(new TextEncoder().encode("defgh"));
        c.close();
      },
    });
    const { bytes, truncated } = await readCapped(new Response(body), 5);
    expect(new TextDecoder().decode(bytes)).toBe("abcde");
    expect(truncated).toBe(true);
  });

  it("with a zero limit returns nothing and reports truncation for a non-empty body", async () => {
    const { bytes, truncated } = await readCapped(new Response("x"), 0);
    expect(bytes.length).toBe(0);
    expect(truncated).toBe(true);
  });

  it("falls back to arrayBuffer when there is no stream, and still caps", async () => {
    const res = { body: null, arrayBuffer: async () => new TextEncoder().encode("abcdefg").buffer as ArrayBuffer };
    const { bytes, truncated } = await readCapped(res, 4);
    expect(new TextDecoder().decode(bytes)).toBe("abcd");
    expect(truncated).toBe(true);
  });

  it("handles an empty body", async () => {
    expect(await readCapped(new Response(null, { status: 204 }), 10)).toEqual({ bytes: new Uint8Array(), truncated: false });
  });
});

describe("http_get response size", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("does not download an endless response, and says it was cut", async () => {
    const { body, state } = endless(100_000);
    vi.stubGlobal("fetch", async () => new Response(body));
    const out = await new HttpInstrument().execute("http_get", { url: "http://93.184.216.34/" }, {} as ToolContext);
    expect(out.text).toContain("larger than 2 MB");
    expect(out.text.length).toBeLessThan(21_000);
    expect(state.cancelled).toBe(true);
    expect(state.pulled).toBeLessThan(3_000_000);
  });
});
