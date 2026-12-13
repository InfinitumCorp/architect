import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Browser } from "playwright";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BrowserInstrument } from "../src/instruments/browser.js";
import type { ToolContext } from "../src/instruments/types.js";

// A stand-in for Playwright, so this runs without a browser binary: each context has its own URL and cookie.
function fakeBrowser() {
  const contexts: { closed: boolean; storageState?: string }[] = [];
  let launches = 0;
  let dead = false;
  const launch = async () => {
    launches++;
    dead = false;
    return {
      newContext: async (opts: { storageState?: string }) => {
        if (dead) throw new Error("browser has disconnected");
        const state = { closed: false, storageState: opts.storageState };
        contexts.push(state);
        let url = "about:blank";
        return {
          newPage: async () => ({
            isClosed: () => state.closed || dead,
            goto: async (to: string) => void (url = to),
            url: () => url,
            title: async () => "t",
            waitForLoadState: async () => {},
            screenshot: async () => Buffer.from(url),
          }),
          storageState: async () => ({ visited: url }),
          close: async () => void (state.closed = true),
        };
      },
      close: async () => {},
    } as unknown as Browser;
  };
  return { launch, contexts, launches: () => launches, kill: () => void (dead = true) };
}

const files = new Map<string, string>();
const ctx = (runId: string, owner?: string): ToolContext => ({
  runId,
  owner,
  stepId: "s1",
  runDir: "",
  putFile: async (rel, data) => void files.set(`${runId}/${rel}`, String(data)),
  addEvidence: (e) => ({ id: "ev", stepId: "s1", at: "", ...e }),
});

const open = (browser: BrowserInstrument, c: ToolContext, url: string) => browser.execute("browser_navigate", { url }, c);

let dir: string;
beforeEach(async () => {
  files.clear();
  dir = await mkdtemp(path.join(tmpdir(), "architect-isolation-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("browser sessions are kept apart by run owner", () => {
  it("a guest handoff never carries the operator's or another guest's session", async () => {
    const fake = fakeBrowser();
    const browser = new BrowserInstrument({ launch: fake.launch });
    await open(browser, ctx("op"), "https://operator.example/");
    await open(browser, ctx("g1", "guest:aaaa"), "https://one.example/");

    expect(await browser.handoff(ctx("g2", "guest:bbbb"))).toEqual({});
    expect((await browser.handoff(ctx("g1", "guest:aaaa"))).url).toBe("https://one.example/");
    expect(files.get("g1/handoff/browser-state.json")).not.toContain("operator.example");
    expect((await browser.handoff(ctx("op"))).url).toBe("https://operator.example/");
    expect(fake.contexts).toHaveLength(2);
    expect(fake.launches()).toBe(1);
  });

  it("gives the prepared signed-in session to the operator only", async () => {
    const storageStatePath = path.join(dir, "state.json");
    await writeFile(storageStatePath, "{}");
    const fake = fakeBrowser();
    const browser = new BrowserInstrument({ launch: fake.launch, storageStatePath });
    await open(browser, ctx("g1", "guest:aaaa"), "https://one.example/");
    await open(browser, ctx("op"), "https://operator.example/");
    expect(fake.contexts.map((c) => c.storageState)).toEqual([undefined, storageStatePath]);
  });

  it("closes a guest's session after their last run and keeps the operator's", async () => {
    const fake = fakeBrowser();
    const browser = new BrowserInstrument({ launch: fake.launch });
    await open(browser, ctx("op"), "https://operator.example/");
    await open(browser, ctx("g1", "guest:aaaa"), "https://one.example/");
    await open(browser, ctx("g2", "guest:aaaa"), "https://two.example/");

    await browser.endRun("op");
    await browser.endRun("g1");
    expect(fake.contexts.map((c) => c.closed)).toEqual([false, false]);
    await browser.endRun("g2");
    expect(fake.contexts.map((c) => c.closed)).toEqual([false, true]);
    expect(await browser.handoff(ctx("g2", "guest:aaaa"))).toEqual({});
  });

  it("starts one fresh browser when the old one dies", async () => {
    const fake = fakeBrowser();
    const browser = new BrowserInstrument({ launch: fake.launch });
    await open(browser, ctx("op"), "https://operator.example/");
    fake.kill();
    await open(browser, ctx("g1", "guest:aaaa"), "https://one.example/");
    await open(browser, ctx("op"), "https://operator.example/again");
    expect(fake.launches()).toBe(2);
    expect((await browser.handoff(ctx("g1", "guest:aaaa"))).url).toBe("https://one.example/");
  });
});
