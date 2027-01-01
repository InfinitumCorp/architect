/** The hosted Worker with signing in optional: a guest sees and changes only their own runs. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Conductor as ConductorEngine } from "../src/conductor.js";
import type { ScoreDraft } from "../src/brain.js";
import type { Instrument } from "../src/instruments/types.js";
import worker, { Conductor, type Env } from "../src/worker.js";
import { guestFromCookie } from "../src/guest-access.js";
import { ScriptedBrain } from "./helpers.js";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
}));
vi.mock("@cloudflare/playwright", () => ({ launch: vi.fn() }));

const ALICE = "alice-0123456789abcdef";
const BOB = "bob-0123456789abcdef00";

const draft: ScoreDraft = {
  summary: "Look something up",
  permissions: ["browser", "http.read", "workspace.read", "workspace.write", "ecosystem"],
  startUrl: null,
  steps: [{ title: "Look", instruction: "Look it up", instruments: ["repo"], checkpoint: false }],
  successCriteria: ["found"],
};

const repo: Instrument = {
  name: "repo",
  description: "the owner's repository",
  tools: [],
  execute: async () => ({ text: "" }),
  rules: async () => "OWNER-PRIVATE-RULES",
};

let dir: string;
let arch: ConductorEngine;
let env: Env;
let prompts: string[];

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "conductor-guest-"));
  const brain = new ScriptedBrain(draft, []);
  prompts = [];
  const compose = brain.compose.bind(brain);
  brain.compose = async (...args: unknown[]) => {
    prompts.push(String(args[1]));
    return compose();
  };
  arch = new ConductorEngine({ brain, instruments: [repo], dataDir: path.join(dir, "data") });
  env = { CONDUCTOR_API_TOKEN: "machine-token", CONDUCTOR_RATE_LIMIT_PER_MIN: "off" } as unknown as Env;
  const conductor = new Conductor({} as never, env);
  (conductor as unknown as { conductor: ConductorEngine }).conductor = arch;
  env.CONDUCTOR = { idFromName: () => "main", get: () => conductor } as unknown as Env["CONDUCTOR"];
  // Workers-only comparison used by the machine token check.
  Object.assign(crypto.subtle, {
    timingSafeEqual: (a: ArrayBuffer, b: ArrayBuffer) => Buffer.from(a).equals(Buffer.from(b)),
  });
});
afterEach(async () => {
  delete (crypto.subtle as { timingSafeEqual?: unknown }).timingSafeEqual;
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

type Who = { guest?: string; token?: boolean; headers?: Record<string, string> };
const call = (pathname: string, who: Who, body?: unknown) =>
  worker.fetch(
    new Request(`https://rchtch.app${pathname}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(who.guest ? { "x-conductor-guest": who.guest } : {}),
        ...(who.token ? { authorization: "Bearer machine-token" } : {}),
        ...who.headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  );

const start = async (who: Who, goal: string) => {
  const res = await call("/v1/runs", who, { goal, composeOnly: true });
  expect(res.status).toBe(202);
  return (await res.json()) as { id: string; owner?: string; score: { permissions: string[] } };
};
const ids = async (who: Who) => ((await (await call("/v1/runs", who)).json()) as Array<{ id: string }>).map((r) => r.id).sort();

describe("hosted Worker: guest isolation", () => {
  it("lists and opens only the caller's own runs; the operator sees all", async () => {
    const owners = await start({ token: true }, "owner work");
    const alice = await start({ guest: ALICE }, "alice work");
    const bob = await start({ guest: BOB }, "bob work");

    expect(alice.owner).toBe(`guest:${ALICE}`);
    expect(await ids({ guest: ALICE })).toEqual([alice.id]);
    expect(await ids({})).toEqual([]);
    expect(await ids({ token: true })).toEqual([owners.id, alice.id, bob.id].sort());

    for (const other of [owners.id, bob.id]) {
      for (const sub of ["", "/events", "/walkthrough", "/evidence/a.png"]) {
        expect((await call(`/v1/runs/${other}${sub}`, { guest: ALICE })).status, sub).toBe(404);
      }
      for (const action of ["perform", "recover", "encore", "cancel", "comments"]) {
        expect((await call(`/v1/runs/${other}/${action}`, { guest: ALICE }, { text: "x" })).status, action).toBe(404);
      }
      expect((await call("/v1/runs", { guest: ALICE }, { goal: "more", followUp: other, composeOnly: true })).status).toBe(404);
    }
    expect((await call(`/v1/runs/${alice.id}`, { guest: ALICE })).status).toBe(200);
  });

  it("ignores a client-sent internal guest header", async () => {
    const alice = await start({ guest: ALICE }, "alice work");
    const spoof = { headers: { "x-conductor-caller-guest": `guest:${ALICE}` } };
    expect(await ids({ ...spoof, guest: BOB })).toEqual([]);
    expect(await ids({ ...spoof, token: true })).toEqual([alice.id]);
  });

  it("gives a guest's plan none of the owner's credentials, rule files or earlier runs", async () => {
    const owners = await start({ token: true }, "owner work");
    expect(owners.score.permissions).toContain("workspace.write");
    expect(prompts.at(-1)).toContain("OWNER-PRIVATE-RULES");

    const alice = await start({ guest: ALICE }, "alice work");
    expect(alice.score.permissions).toEqual(["browser", "http.read"]);
    expect(prompts.at(-1)).not.toContain("OWNER-PRIVATE-RULES");
    expect(await (await call("/v1/knowledge?q=owner+work", { guest: ALICE })).json()).toEqual([]);
  });

  it("shows and decides only the caller's own approvals", async () => {
    const owners = await start({ token: true }, "owner work");
    const decide = vi.spyOn(arch, "decide").mockReturnValue(true);
    vi.spyOn(arch, "pendingApprovals", "get").mockReturnValue([
      { id: "apr_1", runId: owners.id, stepId: "s1", kind: "action", reason: "irreversible", createdAt: new Date().toISOString() },
    ]);
    expect(await (await call("/v1/approvals", { guest: ALICE })).json()).toEqual([]);
    expect((await call("/v1/approvals/apr_1", { guest: ALICE }, { approved: true })).status).toBe(404);
    expect(decide).not.toHaveBeenCalled();
    expect((await call("/v1/approvals/apr_1", { token: true }, { approved: true })).status).toBe(200);
    expect(decide).toHaveBeenCalledOnce();
  });

  it("records who commented and decided from the verified identity, not the client's \"by\"", async () => {
    const alice = await start({ guest: ALICE }, "alice work");
    const comment = async (who: Who, by?: string) =>
      (await (await call(`/v1/runs/${alice.id}/comments`, who, { target: "score", text: "note", by })).json()) as { by?: string };
    expect((await comment({ guest: ALICE }, "william")).by).toBe("guest");
    expect((await comment({ token: true }, "chrome-extension")).by).toBe("chrome-extension");

    const decide = vi.spyOn(arch, "decide").mockReturnValue(true);
    vi.spyOn(arch, "pendingApprovals", "get").mockReturnValue([
      { id: "apr_1", runId: alice.id, stepId: "s1", kind: "action", reason: "irreversible", createdAt: new Date().toISOString() },
    ]);
    await call("/v1/approvals/apr_1", { guest: ALICE }, { approved: true, by: "william" });
    expect(decide).toHaveBeenLastCalledWith("apr_1", expect.objectContaining({ by: "guest" }));
    await call("/v1/approvals/apr_1", { token: true }, { approved: true });
    expect(decide).toHaveBeenLastCalledWith("apr_1", expect.objectContaining({ by: "api" }));
  });

  it("refuses guests the public download uploads and the owner's OpenClaw agent", async () => {
    const createMultipartUpload = vi.fn(async () => ({ uploadId: "u1" }));
    env.DOWNLOADS = { createMultipartUpload } as unknown as Env["DOWNLOADS"];
    expect((await call("/v1/downloads/app.zip/uploads", { guest: ALICE }, {})).status).toBe(401);
    expect((await call("/v1/openclaw", { guest: ALICE }, { text: "do it" })).status).toBe(401);
    expect(createMultipartUpload).not.toHaveBeenCalled();
    expect((await call("/v1/downloads/app.zip/uploads", { token: true }, {})).status).toBe(201);
  });

  it("keeps the guest id in a cookie for reads that cannot send headers", async () => {
    const res = await call("/v1/runs", { guest: ALICE }, { goal: "alice work", composeOnly: true });
    const run = (await res.json()) as { id: string };
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/HttpOnly; Secure; SameSite=Strict/);
    const sent = { headers: { cookie: cookie.split(";")[0]! } };
    expect((await call(`/v1/runs/${run.id}`, sent)).status).toBe(200);
    // Reads only: a write still needs the header.
    expect((await call(`/v1/runs/${run.id}/comments`, sent, { text: "x" })).status).toBe(404);
    expect(guestFromCookie("a=1; conductor_guest=short")).toBe("");
  });
});

/** A Cumulus ID issuer in memory: signs ES256 access tokens and answers JWKS and userinfo. */
async function issuer(url: string) {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1", use: "sig" };
  const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const sign = async (sub: string) => {
    const claims = { iss: url, aud: "architect", sub, exp: Math.floor(Date.now() / 1000) + 600 };
    const input = `${enc({ alg: "ES256", typ: "at+jwt", kid: "k1" })}.${enc(claims)}`;
    const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(input));
    return `${input}.${Buffer.from(sig).toString("base64url")}`;
  };
  const answer = async (input: unknown, init?: RequestInit) => {
    if (String(input).endsWith("/certs")) return Response.json({ keys: [jwk] });
    const token = new Headers(init?.headers).get("authorization")?.split(" ")[1] ?? "";
    return Response.json(JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString()) as object);
  };
  return { sign, answer };
}

describe("hosted Worker: signed-in run ownership", () => {
  afterEach(() => vi.unstubAllGlobals());

  const signedIn = async () => {
    // The Worker keeps one verifier (and its keys) per issuer, so each test needs its own.
    const url = `https://id.test/realms/${path.basename(dir)}`;
    const id = await issuer(url);
    vi.stubGlobal("fetch", id.answer);
    Object.assign(env, { CID_ISSUER: url, CONDUCTOR_CID_OWNERS: "cid_ann,cid_ben" });
    const as = async (cid: string, headers: Record<string, string> = {}): Promise<Who> => ({
      headers: { authorization: `Bearer ${await id.sign(cid)}`, ...headers },
    });
    return as;
  };

  it("gives each signed-in person's runs their own owner, apart from the operator's", async () => {
    const as = await signedIn();
    const operators = await start({ token: true }, "operator work");
    const ann = await start(await as("cid_ann"), "ann work");
    const ben = await start(await as("cid_ben"), "ben work");

    expect(operators.owner).toBeUndefined();
    expect(ann.owner).toBe("cid_ann");
    expect(ben.owner).toBe("cid_ben");
    // The people admitted to a server still share its run list, and they are not limited like guests.
    expect(await ids(await as("cid_ann"))).toEqual([operators.id, ann.id, ben.id].sort());
    expect(ann.score.permissions).toContain("workspace.write");
  });

  it("makes a follow-up the property of whoever asked for it", async () => {
    const as = await signedIn();
    const operators = await start({ token: true }, "operator work");
    const res = await call("/v1/runs", await as("cid_ann"), { goal: "more", followUp: operators.id, composeOnly: true });
    expect(((await res.json()) as { owner?: string }).owner).toBe("cid_ann");
  });

  it("ignores a client-sent internal cid header", async () => {
    const as = await signedIn();
    const spoof = { "x-conductor-caller-cid": "cid_ben" };
    expect((await start({ token: true, headers: spoof }, "operator work")).owner).toBeUndefined();
    expect((await start({ guest: ALICE, headers: spoof }, "guest work")).owner).toBe(`guest:${ALICE}`);
    expect((await start(await as("cid_ann", spoof), "ann work")).owner).toBe("cid_ann");
  });

  it("records a signed-in person under their own Cumulus ID, not the name the client sends", async () => {
    const as = await signedIn();
    const run = await start(await as("cid_ann"), "ann work");
    const res = await call(`/v1/runs/${run.id}/comments`, await as("cid_ann"), { target: "score", text: "note", by: "cid_ben" });
    expect(await res.json()).toMatchObject({ by: "cid_ann" });
  });
});
