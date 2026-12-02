import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { hrvstBoot, relayUsage, usageEndpoint, usageEndpointOrOff } from "../src/hrvst-usage.js";

const ENDPOINT = "https://hrvst.example/v1/usage";

describe("HRVST usage endpoint", () => {
  it("is off when unset", () => {
    expect(usageEndpoint({})).toBe("");
    expect(hrvstBoot({})).toContain("nothing is sent");
  });

  it("accepts https ending in /v1/usage and trims a trailing slash", () => {
    expect(usageEndpoint({ HRVST_USAGE_ENDPOINT: `${ENDPOINT}/` })).toBe(ENDPOINT);
    expect(usageEndpoint({ HRVST_USAGE_ENDPOINT: "http://localhost:8080/v1/usage" })).toBe("http://localhost:8080/v1/usage");
  });

  it("refuses values that would leak tokens", () => {
    for (const bad of ["http://hrvst.example/v1/usage", "https://u:p@hrvst.example/v1/usage", "https://hrvst.example/v1/other", "https://hrvst.example/v1/usage?x=1", "nope"]) {
      expect(() => usageEndpoint({ HRVST_USAGE_ENDPOINT: bad })).toThrow();
      expect(usageEndpointOrOff({ HRVST_USAGE_ENDPOINT: bad })).toBe("");
    }
  });

  it("boots the official client as app architect against the same-origin relay", () => {
    const js = hrvstBoot({ HRVST_USAGE_ENDPOINT: ENDPOINT });
    expect(js).toContain('app: "architect"');
    expect(js).toContain('endpoint: "/hrvst-usage"');
    expect(js).not.toContain("hrvst.example"); // the browser never learns or calls the HRVST origin
    expect(() => new Function(js)).not.toThrow();
  });

  it("keeps unsent events on the device only under the signed-in Cumulus ID", () => {
    const js = hrvstBoot({ HRVST_USAGE_ENDPOINT: ENDPOINT });
    expect(js).toContain("owner: function ()");
    expect(js).toContain("CumulusID.profile()");
    const client = readFileSync(new URL("../web/hrvst-usage.js", import.meta.url), "utf8");
    expect(client).toContain("hrvst-usage:q:");
  });

  it("ships the official HRVST client verbatim", () => {
    const js = readFileSync(new URL("../web/hrvst-usage.js", import.meta.url), "utf8");
    expect(js).toContain("window.HRVSTUsage = { init }");
    expect(js).toContain('call("/consents", { app })');
    // The current client: typed catalog helpers, experiment assignment and duplicate-safe event ids.
    for (const helper of ["screen,", "feature,", "assign,", "error,", "timing,", "campaign }"]) expect(js).toContain(helper);
    expect(js).toContain('call("/assign"');
    expect(readFileSync(new URL("../extension/src/hrvst-usage.js", import.meta.url), "utf8")).toBe(js);
  });
});

describe("HRVST usage relay", () => {
  const env = { HRVST_USAGE_ENDPOINT: ENDPOINT };
  const post = (path: string, body: string, auth = "Bearer cid-token") =>
    new Request(`https://rchtch.app${path}`, { method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body });

  it("ignores other paths", async () => {
    expect(await relayUsage(new Request("https://rchtch.app/v1/runs"), env)).toBeNull();
  });

  it("forwards events with the caller's own bearer", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return new Response(JSON.stringify({ accepted: 1 }), { status: 200 });
    }) as unknown as typeof fetch;
    const res = await relayUsage(post("/hrvst-usage/events", JSON.stringify({ app: "architect", events: [{ name: "app.open" }] })), env, fetcher);
    expect(res?.status).toBe(200);
    expect(await res?.json()).toEqual({ accepted: 1 });
    expect(seen[0].url).toBe(`${ENDPOINT}/events`);
    expect((seen[0].init.headers as Record<string, string>).authorization).toBe("Bearer cid-token");
  });

  it("refuses unknown actions, GET, missing sign-in, bad JSON and oversize bodies", async () => {
    const never = (async () => { throw new Error("must not be called"); }) as unknown as typeof fetch;
    expect((await relayUsage(post("/hrvst-usage/summary", "{}"), env, never))?.status).toBe(404);
    expect((await relayUsage(new Request("https://rchtch.app/hrvst-usage/events"), env, never))?.status).toBe(405);
    expect((await relayUsage(post("/hrvst-usage/events", "{}", ""), env, never))?.status).toBe(401);
    expect((await relayUsage(post("/hrvst-usage/events", "{nope"), env, never))?.status).toBe(400);
    expect((await relayUsage(post("/hrvst-usage/events", JSON.stringify({ x: "a".repeat(70_000) })), env, never))?.status).toBe(413);
    expect((await relayUsage(post("/hrvst-usage/events", "{}"), {}, never))?.status).toBe(503);
  });

  it("forwards experiment assignment", async () => {
    const seen: string[] = [];
    const fetcher = (async (url: string) => {
      seen.push(url);
      return new Response(JSON.stringify({ variant: "control" }), { status: 200 });
    }) as unknown as typeof fetch;
    const res = await relayUsage(post("/hrvst-usage/assign", JSON.stringify({ app: "architect", experiment: "e", variants: ["control", "b"] })), env, fetcher);
    expect(res?.status).toBe(200);
    expect(seen).toEqual([`${ENDPOINT}/assign`]);
  });

  it("answers 502 when HRVST is unreachable", async () => {
    const down = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    expect((await relayUsage(post("/hrvst-usage/consents", JSON.stringify({ app: "architect" })), env, down))?.status).toBe(502);
  });
});
