import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MODES, chat, ignoreDataDir } from "../src/chat.js";
import type { Architect } from "../src/architect.js";

afterEach(() => vi.restoreAllMocks());

describe("MODES", () => {
  it("rehearse never acts, autopilot never pauses for review", () => {
    expect(MODES.rehearse.autonomy).toBe("rehearsal");
    expect(MODES.auto.review).toBe("always_proceed");
    expect(MODES.plan.review).toBe("request_review");
    expect(MODES.ask.autonomy).toBe("accompaniment");
  });
});

describe("ignoreDataDir", () => {
  it("creates the dir with a catch-all .gitignore and never overwrites it", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arch-chat-"));
    try {
      const dir = path.join(root, "nested", ".architect");
      await ignoreDataDir(dir);
      expect(await readFile(path.join(dir, ".gitignore"), "utf8")).toBe("*\n");
      await ignoreDataDir(dir); // second call must not throw
      expect(await readFile(path.join(dir, ".gitignore"), "utf8")).toBe("*\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("chat", () => {
  it("quits on an initial /exit without starting a run, and removes its SIGINT handler", async () => {
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...a) => void out.push(a.join(" ")));
    const architect = {
      models: () => ({ options: [{ id: "auto", label: "Auto" }] }),
      start: vi.fn(),
    } as unknown as Architect;
    const before = process.listenerCount("SIGINT");
    await chat({ architect, folder: "/tmp/proj", initial: "/exit" });
    expect(process.listenerCount("SIGINT")).toBe(before);
    expect((architect as unknown as { start: ReturnType<typeof vi.fn> }).start).not.toHaveBeenCalled();
    expect(out.join("\n")).toContain("Auto");
    expect(out.join("\n")).toContain("Ask before acting");
  });
});

describe("chat loop", () => {
  async function drive(lines: string[], architect: Partial<Architect>, initial?: string) {
    vi.resetModules();
    const queue = [...lines];
    vi.doMock("node:readline/promises", () => ({
      createInterface: () => ({
        on: () => {},
        close: () => {},
        question: async () => {
          if (!queue.length) throw new Error("closed");
          return queue.shift()!;
        },
      }),
    }));
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...a) => void out.push(a.join(" ")));
    const { chat: chatFresh } = await import("../src/chat.js");
    const full = { models: () => ({ options: [{ id: "auto", label: "Auto" }, { id: "m1", label: "M1" }] }), ...architect } as unknown as Architect;
    await chatFresh({ architect: full, folder: process.cwd(), initial });
    vi.doUnmock("node:readline/promises");
    return out.join("\n");
  }

  it("handles /help, unknown commands, /model switching and EOF", async () => {
    const out = await drive(["/help", "/bogus", "/model nope", "/model m1", ""], {});
    expect(out).toContain("Commands");
    expect(out).toContain("Unknown command /bogus");
    expect(out).toContain('Unknown model "nope"');
    expect(out).toContain("Model: m1");
  });

  it("mode switch with trailing text starts a run in that mode", async () => {
    const start = vi.fn(async () => ({ id: "r1", status: "succeeded" }));
    const out = await drive(["/exit"], {
      start,
      awaitingPlanReview: () => false,
      perform: async (r: unknown) => r,
    } as unknown as Partial<Architect>, "/rehearse do the thing");
    expect(out).toContain("Rehearse");
    expect(start).toHaveBeenCalledTimes(1);
    const calls = start.mock.calls as unknown as Array<[string, { autonomy: string }]>;
    expect(calls[0]![1].autonomy).toBe("rehearsal");
    expect(out).toContain("r1");
  });

  it("reports a failing task without crashing the loop", async () => {
    const start = vi.fn(async () => { throw new Error("boom"); });
    const out = await drive(["/exit"], { start } as unknown as Partial<Architect>, "hello");
    expect(out).toContain("boom");
  });
});
