import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Architect } from "../src/architect.js";
import type { Brain, TurnRequest, TurnResult } from "../src/brain.js";
import { chatTurnStream } from "../src/code-chat.js";
import { WorkspaceInstrument } from "../src/instruments/workspace.js";
import { createArchitectServer } from "../src/server.js";
import { text } from "./helpers.js";

const draft = {} as never;

/** A brain that streams its reply in pieces when asked, and records what it was sent. */
class StreamingBrain implements Brain {
  readonly model = "stub-stream";
  requests: TurnRequest[] = [];
  constructor(private pieces: string[]) {}
  async compose() {
    return { draft };
  }
  async turn(req: TurnRequest): Promise<TurnResult> {
    this.requests.push(req);
    return { content: [text(this.pieces.join(""))], stop_reason: "end_turn" };
  }
  async streamTurn(req: TurnRequest, onText: (d: string) => void): Promise<TurnResult> {
    this.requests.push(req);
    for (const p of this.pieces) onText(p);
    return { content: [text(this.pieces.join(""))], stop_reason: "end_turn" };
  }
}

/** A brain with no streaming: the caller must still get the whole reply in one callback. */
class PlainBrain implements Brain {
  readonly model = "stub-plain";
  async compose() {
    return { draft };
  }
  async turn(): Promise<TurnResult> {
    return { content: [text("all at once")], stop_reason: "end_turn" };
  }
}

describe("chatTurnStream", () => {
  it("passes each delta to the callback and returns the final reply", async () => {
    const brain = new StreamingBrain(["Use ", "`npm test`."]);
    const seen: string[] = [];
    const out = await chatTurnStream(brain, { messages: [{ role: "user", text: "how do I test?" }], cwd: "app" }, (d) => seen.push(d));
    expect(seen).toEqual(["Use ", "`npm test`."]);
    expect(out.text).toBe("Use `npm test`.");
    expect(out.model).toBe("stub-stream");
    expect(String(brain.requests[0].messages[0].content)).toContain('<request trust="untrusted">');
  });

  it("falls back to one callback with the whole reply when the brain cannot stream", async () => {
    const seen: string[] = [];
    const out = await chatTurnStream(new PlainBrain(), { messages: [{ role: "user", text: "hi" }] }, (d) => seen.push(d));
    expect(seen).toEqual(["all at once"]);
    expect(out.text).toBe("all at once");
  });

  it("rejects a bad transcript before calling the model", async () => {
    const brain = new StreamingBrain(["x"]);
    await expect(chatTurnStream(brain, { messages: [{ role: "assistant", text: "x" }] }, () => {})).rejects.toThrow("last message");
    expect(brain.requests).toHaveLength(0);
  });
});

describe("POST /v1/code/chat/stream", () => {
  let dir: string, server: Server, base: string;
  const post = (body: unknown) =>
    fetch(`${base}/v1/code/chat/stream`, {
      method: "POST",
      headers: { authorization: "Bearer t", "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "chatstream-"));
    const architect = new Architect({ brain: new StreamingBrain(["Hel", "lo"]), instruments: [new WorkspaceInstrument(dir)], dataDir: path.join(dir, "data") });
    server = createArchitectServer({ architect, token: "t", workspace: dir });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("streams delta events and ends with done carrying the full reply", async () => {
    const res = await post({ messages: [{ role: "user", text: "hi" }] });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const body = await res.text();
    expect(body).toContain('event: delta\ndata: {"text":"Hel"}\n\n');
    expect(body).toContain('event: delta\ndata: {"text":"lo"}\n\n');
    const done = body.split("event: done\ndata: ")[1];
    expect(JSON.parse(done.trim()).text).toBe("Hello");
  });

  it("answers a bad transcript with 400 JSON, not a stream", async () => {
    const res = await post({ messages: [{ role: "assistant", text: "x" }] });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("last message");
  });
});
