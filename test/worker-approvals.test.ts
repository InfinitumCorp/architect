import { describe, expect, it, vi } from "vitest";

// The Conductor is a Durable Object; outside workerd, stand in a minimal base class.
vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
}));
vi.mock("@cloudflare/playwright", () => ({ launch: vi.fn() }));

const { Conductor } = await import("../src/worker.js");

function conductor(pending: string[] = ["a1"]) {
  const architect = {
    pendingApprovals: pending.map((id) => ({ id, reason: "push to main" })),
    decide: vi.fn((id: string) => pending.includes(id)),
  };
  const ctx = { storage: { setAlarm: vi.fn(async () => {}) }, waitUntil: vi.fn() };
  const c = new Conductor(ctx as never, { SUPABASE_URL: "" } as never);
  (c as unknown as { architect: unknown }).architect = architect;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await c.fetch(
      new Request(`https://do${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) }),
    );
    return { status: res.status, body: (await res.json()) as unknown };
  };
  return { call, architect };
}

describe("hosted Conductor approvals", () => {
  it("lists pending approvals", async () => {
    const { call } = conductor(["a1", "a2"]);
    const res = await call("GET", "/v1/approvals");
    expect(res.status).toBe(200);
    expect((res.body as { id: string }[]).map((p) => p.id)).toEqual(["a1", "a2"]);
  });

  it.each([{ approved: true }, { approved: false, note: "not yet" }])("decides with %o", async (b) => {
    const { call, architect } = conductor();
    const res = await call("POST", "/v1/approvals/a1", { ...b, by: "will" });
    expect(res.status).toBe(200);
    expect(architect.decide).toHaveBeenCalledWith("a1", expect.objectContaining({ approved: b.approved, by: "will" }));
  });

  it.each([{}, { approved: "true" }, { approved: 1 }, { approved: null }])(
    "rejects a non-boolean answer %o with 400 and decides nothing",
    async (b) => {
      const { call, architect } = conductor();
      const res = await call("POST", "/v1/approvals/a1", b);
      expect(res.status).toBe(400);
      expect(architect.decide).not.toHaveBeenCalled();
    },
  );

  it("answers 404 for an unknown approval id", async () => {
    const { call } = conductor();
    expect((await call("POST", "/v1/approvals/nope", { approved: true })).status).toBe(404);
  });
});
