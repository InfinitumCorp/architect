import { describe, expect, it } from "vitest";
import { ArchitectClient, ArchitectError } from "../src/sdk.js";

describe("SDK errors", () => {
  it("reports a non-JSON error page as an ArchitectError with its status", async () => {
    const client = new ArchitectClient({
      baseUrl: "http://x",
      fetch: (async () => new Response("<html>Bad gateway</html>", { status: 502, statusText: "Bad Gateway" })) as unknown as typeof fetch,
    });
    const err = await client.getRun("run_abc").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ArchitectError);
    expect((err as ArchitectError).status).toBe(502);
  });

  it("encodes ids in paths", async () => {
    const urls: string[] = [];
    const client = new ArchitectClient({
      baseUrl: "http://x",
      fetch: (async (url: string) => {
        urls.push(url);
        return new Response("{}", { status: 200 });
      }) as unknown as typeof fetch,
    });
    await client.getRun("run_a/../b");
    expect(urls[0]).toBe("http://x/v1/runs/run_a%2F..%2Fb");
  });

  it("closes the event stream when the caller stops reading", async () => {
    let cancelled = false;
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode(`event: x\ndata: ${JSON.stringify({ runId: "run_a", type: "step.started", at: "t", data: {} })}\n\n`));
      },
      cancel() {
        cancelled = true;
      },
    });
    const client = new ArchitectClient({ baseUrl: "http://x", fetch: (async () => new Response(body)) as unknown as typeof fetch });
    for await (const ev of client.events("run_a")) {
      expect(ev.type).toBe("step.started");
      break;
    }
    expect(cancelled).toBe(true);
  });
});
