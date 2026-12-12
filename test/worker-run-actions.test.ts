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

type FakeRun = { id: string; status: string };

function conductor(run: FakeRun, opts: { active?: boolean; awaitingReview?: boolean } = {}) {
  const calls: string[] = [];
  const architect = {
    store: {
      load: vi.fn(async (id: string) => {
        if (id !== run.id) throw new Error(`run ${id} not found`);
        return run;
      }),
    },
    isActive: vi.fn(() => !!opts.active),
    awaitingPlanReview: vi.fn(() => !!opts.awaitingReview),
    approvePlan: vi.fn(async () => run),
    perform: vi.fn(async () => {
      calls.push("perform");
      return run;
    }),
    recover: vi.fn(async (_id: string, o: { onStarted?: () => void }) => {
      calls.push("recover");
      o.onStarted?.();
      return run;
    }),
    prepareEncore: vi.fn(async () => {
      calls.push("prepareEncore");
      return { ...run, id: "run-2", status: "composed" };
    }),
    cancel: vi.fn(() => calls.push("cancel")),
  };
  const ctx = { storage: { setAlarm: vi.fn(async () => {}) }, waitUntil: vi.fn() };
  const c = new Conductor(ctx as never, { SUPABASE_URL: "" } as never);
  (c as unknown as { architect: unknown }).architect = architect;
  const post = async (action: string, body: unknown = {}) => {
    const res = await c.fetch(new Request(`https://do/v1/runs/${run.id}/${action}`, { method: "POST", body: JSON.stringify(body) }));
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  return { post, calls, architect };
}

describe("hosted Conductor run actions", () => {
  it("refuses to perform a run that is already performing", async () => {
    const { post, calls } = conductor({ id: "r1", status: "composed" }, { active: true });
    const res = await post("perform");
    expect(res.status).toBe(409);
    expect(calls).toEqual([]);
  });

  it("performs a composed, idle run", async () => {
    const { post, calls } = conductor({ id: "r1", status: "composed" });
    expect((await post("perform")).status).toBe(202);
    expect(calls).toEqual(["perform"]);
  });

  it.each(["succeeded", "rehearsed"])("answers 409 when recovering a %s run", async (status) => {
    const { post, calls } = conductor({ id: "r1", status });
    const res = await post("recover");
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/already finished/);
    expect(calls).toEqual([]);
  });

  it("recovers a failed run and answers once it is performing again", async () => {
    const { post, calls } = conductor({ id: "r1", status: "failed" });
    expect((await post("recover")).status).toBe(202);
    expect(calls).toEqual(["recover"]);
  });

  it("refuses an encore while the run waits for plan review", async () => {
    const { post, calls } = conductor({ id: "r1", status: "composed" }, { awaitingReview: true });
    expect((await post("encore")).status).toBe(409);
    expect(calls).toEqual([]);
  });

  it("prepares an encore in the request and returns the new run", async () => {
    const { post, calls } = conductor({ id: "r1", status: "succeeded" });
    const res = await post("encore", { inputs: { a: "1" } });
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ id: "run-2", ok: true });
    expect(calls).toEqual(["prepareEncore", "perform"]);
  });

  it("surfaces a failing encore preparation instead of swallowing it", async () => {
    const { post, architect } = conductor({ id: "r1", status: "succeeded" });
    architect.prepareEncore.mockRejectedValueOnce(new Error("run r1 not found"));
    expect((await post("encore")).status).toBe(404);
    expect(architect.perform).not.toHaveBeenCalled();
  });

  it("answers 409 when cancelling a run that is not performing", async () => {
    const { post, calls } = conductor({ id: "r1", status: "succeeded" });
    expect((await post("cancel")).status).toBe(409);
    expect(calls).toEqual([]);
  });

  it("cancels a performing run", async () => {
    const { post, calls } = conductor({ id: "r1", status: "performing" }, { active: true });
    expect((await post("cancel")).status).toBe(202);
    expect(calls).toEqual(["cancel"]);
  });
});
