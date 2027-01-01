/** Request bodies are capped before they are read into memory, on routes anyone can call. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Conductor as ConductorEngine } from "../src/conductor.js";
import { handleGitHubWebhook } from "../src/github-webhook.js";
import { requestText } from "../src/read-capped.js";
import worker, { Conductor, type Env } from "../src/worker.js";
import { ScriptedBrain } from "./helpers.js";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
}));
vi.mock("@cloudflare/playwright", () => ({ launch: vi.fn() }));

/** A body with no content-length that never ends; counts what was taken from it. */
function endless() {
  const seen = { bytes: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      seen.bytes += 100_000;
      c.enqueue(new Uint8Array(100_000).fill(97));
    },
    cancel() {
      seen.cancelled = true;
    },
  });
  return { seen, body };
}
const post = (url: string, body: BodyInit | ReadableStream, headers: Record<string, string> = {}) =>
  new Request(url, { method: "POST", headers, body: body as BodyInit, duplex: "half" } as RequestInit);

let dir: string;
let env: Env;

beforeEach(async () => {
  Object.assign(crypto.subtle, { timingSafeEqual: (a: ArrayBuffer, b: ArrayBuffer) => Buffer.from(a).equals(Buffer.from(b)) });
  dir = await mkdtemp(path.join(tmpdir(), "conductor-cap-"));
  const draft = { summary: "s", permissions: [], startUrl: null, steps: [{ title: "t", instruction: "i", instruments: [], checkpoint: false }], successCriteria: ["ok"] };
  const arch = new ConductorEngine({ brain: new ScriptedBrain(draft, []), instruments: [], dataDir: path.join(dir, "data") });
  env = { CONDUCTOR_API_TOKEN: "machine-token", CONDUCTOR_RATE_LIMIT_PER_MIN: "off" } as unknown as Env;
  const conductor = new Conductor({} as never, env);
  (conductor as unknown as { conductor: ConductorEngine }).conductor = arch;
  env.CONDUCTOR = { idFromName: () => "main", get: () => conductor } as unknown as Env["CONDUCTOR"];
});
afterEach(async () => {
  delete (crypto.subtle as { timingSafeEqual?: unknown }).timingSafeEqual;
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const guest = { "x-conductor-guest": "alice-0123456789abcdef" };

describe("request body caps", () => {
  it("returns the text up to the limit and null above it", async () => {
    expect(await requestText(post("https://x.test", "abcde"), 5)).toBe("abcde");
    expect(await requestText(post("https://x.test", "abcdef"), 5)).toBeNull();
    // The limit counts bytes, not characters.
    expect(await requestText(post("https://x.test", "\u00e9\u00e9\u00e9"), 5)).toBeNull();
  });

  const refused = async (route: string) => {
    const { seen, body } = endless();
    const res = await worker.fetch(post(`https://rchtch.app${route}`, body, guest), env);
    expect(res.status).toBe(413);
    expect(seen.cancelled).toBe(true);
    expect(seen.bytes).toBeLessThan(2_000_000);
  };

  it.each(["/v1/search", "/v1/search/deep", "/v1/conjure"])("stops reading an endless guest body on %s", refused);

  it("stops reading an endless comment on the guest's own run", async () => {
    const res = await worker.fetch(post("https://rchtch.app/v1/runs", JSON.stringify({ goal: "look", composeOnly: true }), guest), env);
    const { id } = (await res.json()) as { id: string };
    await refused(`/v1/runs/${id}/comments`);
  });

  it("answers 413 to an oversized guest run and still starts one with a large image", async () => {
    const run = (goal: string, extra: object = {}) =>
      worker.fetch(post("https://rchtch.app/v1/runs", JSON.stringify({ goal, composeOnly: true, ...extra }), guest), env);
    expect((await run("x".repeat(25_000_001))).status).toBe(413);
    expect((await run("look", { images: [{ mediaType: "image/png", base64: "A".repeat(3_000_000) }] })).status).toBe(202);
  });

  it("stops an unsigned webhook delivery at 1 MB", async () => {
    const { seen, body } = endless();
    const start = vi.fn();
    const res = await handleGitHubWebhook(post("https://x.test/github/webhook", body), { GITHUB_WEBHOOK_SECRET: "s", GITHUB_TOKEN: "t" }, start);
    expect(res.status).toBe(413);
    expect(seen.cancelled).toBe(true);
    expect(seen.bytes).toBeLessThan(2_000_000);
    expect(start).not.toHaveBeenCalled();
  });
});
