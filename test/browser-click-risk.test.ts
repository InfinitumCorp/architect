import { describe, expect, it } from "vitest";
import type { Browser } from "playwright";
import { BrowserInstrument } from "../src/instruments/browser.js";

/** A fake browser whose only element answers `evaluate` with `label` (or throws `error`). */
function fakeBrowser(element: { label?: unknown; error?: Error }) {
  const page = {
    isClosed: () => false,
    locator: () => ({
      first: () => ({
        evaluate: async () => {
          if (element.error) throw element.error;
          return element.label;
        },
      }),
    }),
  };
  const browser = {
    newContext: async () => ({ newPage: async () => page }),
    close: async () => {},
  };
  return async () => browser as unknown as Browser;
}

function clickRisk(launch: () => Promise<Browser>) {
  const instrument = new BrowserInstrument({ launch });
  const spec = instrument.tools.find((t) => t.name === "browser_click")!;
  return spec.risk as (input: Record<string, unknown>) => Promise<string>;
}

describe("browser_click risk", () => {
  it("rates a plain button as write and a payment button as irreversible", async () => {
    expect(await clickRisk(fakeBrowser({ label: "Get price" }))({ ref: "e3" })).toBe("write");
    expect(await clickRisk(fakeBrowser({ label: "Place order" }))({ ref: "e4" })).toBe("irreversible");
  });

  it("fails closed when the element's label cannot be read", async () => {
    const risk = clickRisk(fakeBrowser({ error: new Error("Timeout 2000ms exceeded") }));
    expect(await risk({ ref: "e7" })).toBe("irreversible");
  });

  it("fails closed when the browser cannot be started", async () => {
    const risk = clickRisk(async () => {
      throw new Error("browser crashed");
    });
    expect(await risk({ ref: "e1" })).toBe("irreversible");
  });

  it("treats a non-string label as empty", async () => {
    expect(await clickRisk(fakeBrowser({ label: undefined }))({ ref: "e2" })).toBe("write");
  });

  it("rates a malformed ref as write: the click itself is refused", async () => {
    const risk = clickRisk(fakeBrowser({ error: new Error("should not be reached") }));
    expect(await risk({ ref: "button.pay" })).toBe("write");
    expect(await risk({})).toBe("write");
  });
});
