import { describe, expect, it } from "vitest";
import { assertOdinBaseUrl, HttpOdinClient, readOdinEnvelope, toOdinOrder } from "../src/odin.js";
import { MilError } from "../src/validate.js";
import type { Task } from "../src/types.js";

describe("ODIN client", () => {
  it("allows https and localhost, and refuses credentials and other cleartext", () => {
    expect(assertOdinBaseUrl("https://odin.example").origin).toBe("https://odin.example");
    expect(assertOdinBaseUrl("http://127.0.0.1:7348").origin).toBe("http://127.0.0.1:7348");
    expect(() => assertOdinBaseUrl("http://odin.example")).toThrow(/https/);
    expect(() => assertOdinBaseUrl("https://user:secret@odin.example")).toThrow(/credentials/);
    expect(() => assertOdinBaseUrl("https://odin.example/decide")).toThrow(/without a path/);
    expect(() => assertOdinBaseUrl("https://odin.example/?token=1")).toThrow(/query/);
  });

  it("unwraps a decide envelope and nothing else", () => {
    expect(readOdinEnvelope({ odin: "decide", version: 1, plan: { id: "plan.1" } })).toEqual({ id: "plan.1" });
    expect(() => readOdinEnvelope({ odin: "act", version: 1, plan: {} })).toThrow(/decide/);
    expect(() => readOdinEnvelope({ odin: "decide", version: 2, plan: {} })).toThrow(/version/);
  });

  it("does not follow a redirect or send the token to another origin", async () => {
    const seen: Array<{ url: string; authorization: string | null; redirect: RequestRedirect | undefined }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      seen.push({
        url,
        authorization: new Headers(init?.headers).get("authorization"),
        redirect: init?.redirect,
      });
      return new Response(null, { status: 302, headers: { location: "http://evil.example/steal" } });
    };
    const client = new HttpOdinClient({ baseUrl: "http://127.0.0.1:9", token: "odin-test-token-1", fetchImpl });
    await expect(client.pullPlans()).rejects.toThrow(/redirect refused/);
    expect(seen[0]?.redirect).toBe("manual");
    expect(seen[0]?.authorization).toBe("Bearer odin-test-token-1");
    expect(seen[0]?.url).toBe("http://127.0.0.1:9/architect-mil/v1/plans");
  });

  it("reads an order reference and ignores extra response fields", async () => {
    const fetchImpl: typeof fetch = async () => new Response(JSON.stringify({ odinRef: "odin.1", extra: true }), { status: 200 });
    const client = new HttpOdinClient({ baseUrl: "https://odin.example", token: "odin-test-token-1", fetchImpl });
    const drafted = {
      id: "plan.1::line.1",
      planId: "plan.1",
      lineId: "line.1",
      summary: "Hold the relay",
      assetClass: "system",
      assignee: "sys.relay-1",
      effect: "communications",
      instruction: "Keep the relay available.",
      constraints: [],
      phase: "released",
      decisions: [
        {
          id: "dec.1",
          taskId: "plan.1::line.1",
          from: "approved",
          to: "released",
          commanderId: "cdr.example",
          at: "2026-12-13T08:00:03.000Z",
          authority: "auth.3",
          statement: "I order released for this task.",
          accepted: true,
        },
      ],
      createdAt: "2026-12-13T06:30:00.000Z",
      updatedAt: "2026-12-13T08:00:03.000Z",
    } satisfies Task;
    expect((await client.pushOrder(toOdinOrder(drafted))).odinRef).toBe("odin.1");
  });

  it("refuses to build an order for a draft", () => {
    const task = {
      id: "plan.1::line.1",
      planId: "plan.1",
      lineId: "line.1",
      summary: "Hold",
      assetClass: "system",
      assignee: "sys.relay-1",
      effect: "communications",
      instruction: "Wait.",
      constraints: [],
      phase: "approved",
      decisions: [],
      createdAt: "2026-12-13T06:30:00.000Z",
      updatedAt: "2026-12-13T06:30:00.000Z",
    } satisfies Task;
    expect(() => toOdinOrder(task)).toThrow(MilError);
  });
});
