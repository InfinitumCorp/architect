import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpInstrument, cleanHeaders, sendRisk } from "../src/instruments/http.js";

function riskOf(input: Record<string, unknown>) {
  const spec = new HttpInstrument().tools.find((t) => t.name === "http_send")!;
  return typeof spec.risk === "function" ? spec.risk(input) : spec.risk;
}

describe("http_send risk rating", () => {
  it("rates POST and DELETE as irreversible in any casing", async () => {
    for (const method of ["POST", "post", "Post", " delete ", "DELETE", "dElEtE"]) {
      expect(await riskOf({ method, url: "https://example.com/" })).toBe("irreversible");
    }
  });

  it("rates PUT and PATCH as write", async () => {
    for (const method of ["PUT", "put", "PATCH", "patch"]) {
      expect(sendRisk({ method })).toBe("write");
    }
  });

  it("treats a missing or unknown method as irreversible", () => {
    expect(sendRisk({})).toBe("irreversible");
    expect(sendRisk({ method: 7 })).toBe("irreversible");
    expect(sendRisk({ method: "TRACE" })).toBe("irreversible");
  });
});

describe("http_send execution", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("refuses methods outside POST/PUT/PATCH/DELETE before any request", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const http = new HttpInstrument();
    for (const method of ["GET", "TRACE", "CONNECT", "", undefined]) {
      await expect(http.execute("http_send", { method, url: "https://93.184.215.14/" })).rejects.toThrow(/method must be/);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sends the normalised method and strips Host in any casing", async () => {
    const fetchSpy = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const http = new HttpInstrument();
    const out = await http.execute("http_send", {
      method: "delete",
      url: "https://93.184.215.14/item/1",
      headers: { HOST: "internal.example", "x-ok": "1", "x-bad": { nested: true } },
    });
    expect(out.isError).toBe(false);
    const init = (fetchSpy.mock.calls[0] as unknown as [URL, RequestInit])[1];
    expect(init.method).toBe("DELETE");
    expect(init.headers).toEqual({ "x-ok": "1" });
  });
});

describe("cleanHeaders", () => {
  it("ignores non-object input and non-string values", () => {
    expect(cleanHeaders(undefined)).toEqual({});
    expect(cleanHeaders("x")).toEqual({});
    expect(cleanHeaders(["a"])).toEqual({});
    expect(cleanHeaders({ Host: "a", hOsT: "b", a: "1", b: 2 })).toEqual({ a: "1" });
  });
});
