import { describe, expect, it } from "vitest";
import type { Browser } from "playwright";
import { BrowserInstrument } from "../src/instruments/browser.js";
import type { ToolContext } from "../src/instruments/types.js";
import type { Score } from "../src/types.js";

/** A stand-in browser (no Chromium needed) that records the context's route guard. */
function fakeBrowser() {
  const handlers: Array<(route: unknown) => unknown> = [];
  let current = "about:blank";
  const page = {
    isClosed: () => false,
    goto: async (url: string) => void (current = url),
    waitForLoadState: async () => {},
    url: () => current,
    title: async () => "page",
  };
  const context = { route: async (_: string, handler: (route: unknown) => unknown) => void handlers.push(handler), newPage: async () => page };
  const browser = { newContext: async () => context, close: async () => {} } as unknown as Browser;
  /** What the guard does with a page load of `url`. */
  const load = async (url: string, navigation = true) => {
    let outcome = "none";
    for (const h of handlers) {
      await h({
        request: () => ({ isNavigationRequest: () => navigation, url: () => url }),
        continue: async () => void (outcome = "continued"),
        abort: async () => void (outcome = "aborted"),
      });
    }
    return outcome;
  };
  return { browser, handlers, load };
}

const ctx = (hosts?: Score["hosts"]): ToolContext =>
  ({ runId: "run_t", stepId: "s1", hosts, addEvidence: () => {}, putFile: async () => {} }) as unknown as ToolContext;

describe("browser run host lists", () => {
  it("holds every page load, not just browser_navigate, to the run's block list", async () => {
    const fake = fakeBrowser();
    const b = new BrowserInstrument({ launch: async () => fake.browser });
    await b.execute("browser_navigate", { url: "https://shop.example/" }, ctx({ block: ["evil.example"] }));
    expect(fake.handlers).toHaveLength(1);
    // A link click or redirect to a blocked host is aborted; other loads and subresources go on.
    expect(await fake.load("https://login.evil.example/x")).toBe("aborted");
    expect(await fake.load("https://shop.example/cart")).toBe("continued");
    expect(await fake.load("https://evil.example/pixel.png", false)).toBe("continued");
  });

  it("holds page loads to the run's allow list", async () => {
    const fake = fakeBrowser();
    const b = new BrowserInstrument({ launch: async () => fake.browser });
    await b.execute("browser_navigate", { url: "https://docs.example/" }, ctx({ allow: ["docs.example"] }));
    expect(await fake.load("https://elsewhere.example/")).toBe("aborted");
    expect(await fake.load("https://api.docs.example/")).toBe("continued");
    expect(b.mayLoad("https://elsewhere.example/")).toBe(false);
  });

  it("follows the lists of the run now using the browser, and adds no guard when there are none", async () => {
    const fake = fakeBrowser();
    const b = new BrowserInstrument({ launch: async () => fake.browser });
    await b.execute("browser_navigate", { url: "https://a.example/" }, ctx());
    expect(fake.handlers).toHaveLength(0);
    // The guard goes on as soon as a run with lists uses the browser (the fake cannot go back).
    await b.execute("browser_back", {}, ctx({ block: ["b.example"] })).catch(() => {});
    expect(fake.handlers).toHaveLength(1);
    expect(await fake.load("https://b.example/")).toBe("aborted");
    // A later run without lists is not held to the earlier run's.
    await b.execute("browser_navigate", { url: "https://b.example/" }, ctx());
    expect(await fake.load("https://b.example/")).toBe("continued");
    expect(fake.handlers).toHaveLength(1);
  });
});
