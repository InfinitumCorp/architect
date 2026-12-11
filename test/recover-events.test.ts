import { describe, expect, it } from "vitest";
import { ArchitectClient } from "../src/sdk.js";

const status = (s: string) => `event: run.status\ndata: ${JSON.stringify({ runId: "r", type: "run.status", at: "", data: { status: s } })}\n\n`;
const recovering = `event: run.recovering\ndata: ${JSON.stringify({ runId: "r", type: "run.recovering", at: "", data: {} })}\n\n`;

/** A client whose event stream sends `chunks` and then stays open, as the server's does. */
function client(chunks: string[]) {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk));
    },
  });
  return new ArchitectClient({ baseUrl: "http://x", fetch: (async () => new Response(body)) as typeof fetch });
}

async function statuses(chunks: string[]) {
  const seen: unknown[] = [];
  for await (const ev of client(chunks).events("r")) if (ev.type === "run.status") seen.push(ev.data.status);
  return seen;
}

describe("events() on a recovered run", () => {
  it("reads past the earlier attempt's final status", async () => {
    const chunks = [status("failed"), recovering, status("performing"), ": replayed\n\n", status("succeeded")];
    expect(await statuses(chunks)).toEqual(["failed", "performing", "succeeded"]);
  });
  it("reads past it when each event arrives on its own", async () => {
    const chunks = [status("failed"), recovering, status("performing"), status("succeeded"), ": replayed\n\n"];
    expect(await statuses(chunks)).toEqual(["failed", "performing", "succeeded"]);
  });
  it("ends at the replay marker when the run is finished", async () => {
    expect(await statuses([status("performing"), status("failed"), ": replayed\n\n"])).toEqual(["performing", "failed"]);
  });
  it("ends on a quiet stream when the server sends no marker", async () => {
    expect(await statuses([status("succeeded")])).toEqual(["succeeded"]);
  }, 10_000);
});
