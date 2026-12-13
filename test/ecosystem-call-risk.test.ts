import { afterEach, describe, expect, it, vi } from "vitest";
import { EcosystemInstrument } from "../src/instruments/ecosystem.js";

const riskOf = async (eco: EcosystemInstrument, input: Record<string, unknown>) => {
  const risk = eco.tools.find((t) => t.name === "ecosystem_call")!.risk;
  return typeof risk === "function" ? await risk(input) : risk;
};

const eco = () => new EcosystemInstrument([{ key: "spectre", baseUrl: "http://spectre.test" }]);

const mockList = (status: number, body: string) =>
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(body, { status }));

afterEach(() => vi.restoreAllMocks());

describe("ecosystem_call risk when the product's action list cannot be read", () => {
  it("fails closed when the product is unreachable", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    expect(await riskOf(eco(), { product: "spectre", action: "send_invoice" })).toBe("irreversible");
  });

  it("fails closed on an error status", async () => {
    mockList(500, "boom");
    expect(await riskOf(eco(), { product: "spectre", action: "send_invoice" })).toBe("irreversible");
  });

  it("fails closed on a body that is not the standard list", async () => {
    mockList(200, "<html>login</html>");
    expect(await riskOf(eco(), { product: "spectre", action: "a" })).toBe("irreversible");
    vi.restoreAllMocks();
    mockList(200, JSON.stringify({ actions: [] }));
    expect(await riskOf(eco(), { product: "spectre", action: "a" })).toBe("irreversible");
  });

  it("retries the list on the next call and then uses the declaration", async () => {
    const e = eco();
    mockList(503, "down");
    expect(await riskOf(e, { product: "spectre", action: "draft" })).toBe("irreversible");
    vi.restoreAllMocks();
    mockList(200, JSON.stringify([{ name: "draft", risk: "write" }, null, { name: "send", risk: " Irreversible " }]));
    expect(await riskOf(e, { product: "spectre", action: "draft" })).toBe("write");
    expect(await riskOf(e, { product: "spectre", action: "send" })).toBe("irreversible");
  });

  it("treats a string 'true' irreversible flag as irreversible without fetching", async () => {
    const f = vi.spyOn(globalThis, "fetch");
    expect(await riskOf(eco(), { product: "spectre", action: "x", irreversible: "true" })).toBe("irreversible");
    expect(f).not.toHaveBeenCalled();
  });

  it("leaves calls to unconnected products as write (execute refuses them)", async () => {
    const f = vi.spyOn(globalThis, "fetch");
    expect(await riskOf(eco(), { product: "hrvst", action: "x" })).toBe("write");
    expect(f).not.toHaveBeenCalled();
  });
});
