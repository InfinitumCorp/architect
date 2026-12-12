import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CodebaseService } from "../src/code.js";
import { CheckpointStore } from "../src/code-checkpoints.js";
import { ConnectionStore } from "../src/connections.js";
import { AtRest, parseMasterKey } from "../src/crypto/atrest.js";
import { publicDownload } from "../src/downloads.js";
import { capPerOwner } from "../src/fs-safe.js";
import { RunStore } from "../src/store.js";
import type { RunEvent } from "../src/types.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "arch-storage-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const rest = () => new AtRest({ masterKey: parseMasterKey(randomBytes(64).toString("hex")) });
const event = (n: number) => ({ runId: "run_torn0001", type: "step.started", at: new Date().toISOString(), data: { n } }) as unknown as RunEvent;

describe("at-rest encryption", () => {
  it("seals and opens data above the 16 MiB XTS limit", () => {
    const r = rest();
    for (const size of [16 * 1024 * 1024, 16 * 1024 * 1024 + 1]) {
      const data = new Uint8Array(size).fill(3);
      const opened = r.open("big", "x", r.seal("big", "x", data));
      expect(Buffer.from(opened).equals(Buffer.from(data))).toBe(true);
    }
  });
});

describe("event log", () => {
  for (const sealed of [false, true]) {
    it(`keeps working after a half-written line (${sealed ? "encrypted" : "plain"})`, async () => {
      const r = sealed ? rest() : undefined;
      const first = new RunStore(dir, r);
      await first.appendEvent(event(1));
      const file = path.join(dir, "runs", "run_torn0001", "events.jsonl");
      await appendFile(file, sealed ? "SU5GNQEBAQAabc" : '{"runId":"run_to');
      const restarted = new RunStore(dir, r);
      await Promise.all([restarted.appendEvent(event(2)), restarted.appendEvent(event(3))]);
      expect((await restarted.events("run_torn0001")).map((e) => (e.data as { n: number }).n)).toEqual([1, 2, 3]);
    });
  }

  it("writes parallel appends in the order they were made", async () => {
    const store = new RunStore(dir);
    // A large first line takes longest to write, so unqueued appends would overtake it.
    const big = { ...event(1), data: { n: 1, pad: "x".repeat(4 * 1024 * 1024) } };
    const ns = Array.from({ length: 20 }, (_, i) => i + 1);
    await Promise.all(ns.map((n) => store.appendEvent(n === 1 ? big : event(n))));
    expect((await store.events("run_torn0001")).map((e) => (e.data as { n: number }).n)).toEqual(ns);
  });

  it("still fails loudly with the wrong key", async () => {
    await new RunStore(dir, rest()).appendEvent(event(1));
    await expect(new RunStore(dir, rest()).events("run_torn0001")).rejects.toThrow();
  });
});

describe("checkpoints", () => {
  it("refuses more files than it can restore", async () => {
    await writeFile(path.join(dir, "a.txt"), "a");
    const store = new CheckpointStore(new CodebaseService(dir));
    const paths = Array.from({ length: 201 }, (_, i) => `f${i}.txt`);
    await expect(store.save(paths)).rejects.toThrow(/at most 200/);
  });
});

describe("connections", () => {
  it("refuses a target that carries a credential", async () => {
    const store = new ConnectionStore(dir);
    for (const target of ["https://u:pw@host.example/sse", "https://host.example/sse?api_key=abc", "https://host.example/?access_token=abc"]) {
      await expect(store.create({ name: "mcp", target })).rejects.toThrow(/no secrets/);
    }
    await expect(store.create({ name: "mcp", target: "https://host.example/sse?design=1" })).resolves.toBeTruthy();
    await expect(store.create({ name: "app", target: "Linear" })).resolves.toBeTruthy();
  });
});

describe("per-owner caps", () => {
  it("trims only the owner that went over", () => {
    const list = [{ owner: "a", n: 1 }, { owner: "b", n: 2 }, { owner: "b", n: 3 }, { owner: "b", n: 4 }];
    expect(capPerOwner(list, 2).map((x) => x.n)).toEqual([1, 3, 4]);
  });
});

describe("downloads", () => {
  const bytes = "0123456789";
  const bucket = {
    head: async () => ({ size: bytes.length, httpEtag: '"new"' }),
    get: async (_: string, o?: { range?: { offset: number; length: number } }) => ({
      body: o?.range ? bytes.slice(o.range.offset, o.range.offset + o.range.length) : bytes,
    }),
    list: async () => ({ objects: [] }),
  };
  const get = (ifRange: string) => {
    const req = new Request("https://x.example/download/app.zip", { headers: { range: "bytes=5-", "if-range": ifRange } });
    return publicDownload(req, bucket as never);
  };

  it("resumes only the same build", async () => {
    expect((await get('"new"'))!.status).toBe(206);
    const replaced = (await get('"old"'))!;
    expect(replaced.status).toBe(200);
    expect(await replaced.text()).toBe(bytes);
  });
});
