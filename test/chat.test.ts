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
