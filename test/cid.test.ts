import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Architect } from "../src/architect.js";
import { actorName, checkAccess, cidIssuer, recordedActor, cidOwners, createCidVerifier, FOREVER_ADMIN, isCidOwner, isForeverAdmin, presentedToken, type CidVerifier } from "../src/cid.js";
import { createArchitectServer } from "../src/server.js";
import { ScriptedBrain } from "./helpers.js";

const OWNER = "cid-token-of-the-owner-0123456789";
const STRANGER = "cid-token-of-a-stranger-0123456789";
const verify: CidVerifier = async (t) =>
  t === OWNER ? { cid: "C123", username: "william", email: "w@example.com" } : t === STRANGER ? { cid: "C999", username: "someone" } : null;
const same = (a: string, b: string) => a === b;

const ISSUER = "https://id.cumuluscloud.app/realms/cumulus";
const b64u = (v: unknown) => Buffer.from(typeof v === "string" ? v : new Uint8Array(v as ArrayBuffer)).toString("base64url");
async function keys() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1", use: "sig", alg: "ES256" };
  const sign = async (over: Record<string, unknown> = {}, typ = "at+jwt") => {
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: ISSUER, aud: "architect", sub: "cid_7c1e", client_id: "architect", sid: "s1", iat: now, exp: now + 600, ...over };
    const h = b64u(JSON.stringify({ alg: "ES256", typ, kid: "k1" }));
    const p = b64u(JSON.stringify(claims));
    const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(`${h}.${p}`));
    return `${h}.${p}.${b64u(sig)}`;
  };
  return { jwk, sign };
}

describe("Cumulus ID access", () => {
  it("reads owners and the issuer from the environment", () => {
    expect(cidOwners(" William, C123 ,,")).toEqual(["william", "c123"]);
    expect(cidOwners(undefined)).toEqual([]);
    expect(cidIssuer({})).toBe("https://id.cumuluscloud.app/realms/cumulus");
    expect(cidIssuer({ CID_ISSUER: "https://ru.id.example/realms/cumulus/" })).toBe("https://ru.id.example/realms/cumulus");
    expect(cidIssuer({ CID_ISSUER: "http://plain.example" })).toBe("https://id.cumuluscloud.app/realms/cumulus");
  });

  it("matches owners by cid, username, handle or email", () => {
    expect(isCidOwner({ cid: "C1", email: "A@B.co" }, ["a@b.co"])).toBe(true);
    expect(isCidOwner({ cid: "C1" }, ["c2"])).toBe(false);
    expect(isCidOwner(null, ["c1"])).toBe(false);
  });

  it("never matches an owner email the issuer says is unconfirmed", () => {
    expect(isCidOwner({ cid: "C1", email: "a@b.co", emailVerified: false }, ["a@b.co"])).toBe(false);
    // An issuer that uses emails as usernames carries the same unconfirmed address there.
    expect(isCidOwner({ cid: "C1", username: "a@b.co", emailVerified: false }, ["a@b.co"])).toBe(false);
    expect(isCidOwner({ cid: "C1", email: "a@b.co", emailVerified: true }, ["a@b.co"])).toBe(true);
    // A cid or username owner entry is not about the email.
    expect(isCidOwner({ cid: "C1", username: "will", emailVerified: false }, ["will"])).toBe(true);
    expect(isForeverAdmin({ cid: "x", email: FOREVER_ADMIN, emailVerified: false })).toBe(false);
  });

  it("admits the machine token and owner Cumulus IDs, and nobody else", async () => {
    const opts = { apiToken: "machine", owners: ["william"], verify, tokenMatches: same };
    expect(await checkAccess("machine", opts)).toMatchObject({ ok: true, by: "token" });
    expect(await checkAccess(OWNER, opts)).toMatchObject({ ok: true, by: "cid", profile: { cid: "C123" } });
    expect(await checkAccess(STRANGER, opts)).toMatchObject({ ok: false, status: 403 });
    expect(await checkAccess("nonsense", opts)).toMatchObject({ ok: false, status: 401 });
    expect(await checkAccess("", opts)).toMatchObject({ ok: false, status: 401 });
  });

  it("always admits the forever admin and flags admin, even when not listed", async () => {
    const ADMIN = "cid-token-of-william-0123456789";
    const verifyAdmin: CidVerifier = async (t) => (t === ADMIN ? { cid: "Cwil", email: FOREVER_ADMIN } : verify(t));
    // Owners lists someone else; the forever admin is still admitted and marked admin.
    const opts = { owners: ["someone-else"], verify: verifyAdmin, tokenMatches: same };
    expect(await checkAccess(ADMIN, opts)).toMatchObject({ ok: true, by: "cid", admin: true, profile: { email: FOREVER_ADMIN } });
    // A normal owner is admitted but is not an admin.
    expect(await checkAccess(OWNER, { owners: ["william"], verify, tokenMatches: same })).toMatchObject({ ok: true, by: "cid", admin: false });
    expect(isForeverAdmin({ cid: "x", email: "WILLIAM@cumuluscloud.app" })).toBe(true);
    expect(isForeverAdmin({ cid: "x", email: "someone@else.com" })).toBe(false);
    expect(isForeverAdmin(null)).toBe(false);
  });

  it("stays closed (hosted) or open (local) with nothing configured", async () => {
    expect(await checkAccess("", { owners: [], verify, tokenMatches: same })).toMatchObject({ ok: false, status: 503 });
    expect(await checkAccess("", { owners: [], verify, tokenMatches: same, open: true })).toMatchObject({ ok: true, by: "open" });
  });

  it("says when the issuer can't be reached", async () => {
    const down: CidVerifier = async () => {
      throw new Error("down");
    };
    expect(await checkAccess(OWNER, { owners: ["william"], verify: down, tokenMatches: same })).toMatchObject({ ok: false, status: 502 });
  });

  it("reads the bearer from the header, else ?token=", () => {
    const u = new URL("https://x/v1/runs?token=q");
    expect(presentedToken("Bearer h", u)).toBe("h");
    expect(presentedToken(undefined, u)).toBe("q");
  });

  it("verifies the access token against the JWKS, then asks userinfo once per token", async () => {
    const { jwk, sign } = await keys();
    const calls: string[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push(`${url} ${(init?.headers as Record<string, string>).authorization ?? ""}`.trim());
      if (url.endsWith("/certs")) return new Response(JSON.stringify({ keys: [jwk] }));
      return new Response(JSON.stringify({ sub: "cid_7c1e", preferred_username: "william", email: "w@cumuluscloud.app" }), { status: 200 });
    }) as unknown as typeof fetch;
    const v = createCidVerifier({ issuer: `${ISSUER}/`, fetch: fake });
    const token = await sign();
    expect(await v(token)).toEqual({ cid: "cid_7c1e", username: "william", email: "w@cumuluscloud.app", handle: undefined, name: undefined });
    expect(await v(token)).toMatchObject({ cid: "cid_7c1e" });
    expect(calls).toEqual([`${ISSUER}/protocol/openid-connect/certs`, `${ISSUER}/protocol/openid-connect/userinfo Bearer ${token}`]);
    expect(await v("bad token with spaces")).toBeNull();
    expect(await v(OWNER)).toBeNull();
    expect(calls).toHaveLength(2);
  });

  it("carries the issuer's email_verified into the profile", async () => {
    const { jwk, sign } = await keys();
    const info = (extra: Record<string, unknown>) =>
      (async (url: string) =>
        url.endsWith("/certs")
          ? new Response(JSON.stringify({ keys: [jwk] }))
          : new Response(JSON.stringify({ sub: "cid_7c1e", email: "w@cumuluscloud.app", ...extra }))) as unknown as typeof fetch;
    expect(await createCidVerifier({ issuer: ISSUER, fetch: info({ email_verified: false }) })(await sign())).toMatchObject({ emailVerified: false });
    expect(await createCidVerifier({ issuer: ISSUER, fetch: info({ email_verified: true }) })(await sign())).toMatchObject({ emailVerified: true });
    expect((await createCidVerifier({ issuer: ISSUER, fetch: info({}) })(await sign()))?.emailVerified).toBeUndefined();
  });

  it("refuses another issuer, client, type, key, expiry or subject without asking userinfo", async () => {
    const { jwk, sign } = await keys();
    let userinfo = 0;
    const fake = (async (url: string) => {
      if (url.endsWith("/certs")) return new Response(JSON.stringify({ keys: [jwk] }));
      userinfo++;
      return new Response(JSON.stringify({ sub: "cid_7c1e" }));
    }) as unknown as typeof fetch;
    const v = createCidVerifier({ fetch: fake });
    expect(await v(await sign({ iss: "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_x" }))).toBeNull();
    expect(await v(await sign({ aud: "scalvs" }))).toBeNull();
    expect(await v(await sign({}, "JWT"))).toBeNull();
    expect(await v(await sign({ exp: Math.floor(Date.now() / 1000) - 3600 }))).toBeNull();
    expect(await v(await sign({ sub: "C123" }))).toBeNull();
    expect(await v(await (await keys()).sign())).toBeNull();
    expect(userinfo).toBe(0);
    const mismatch = createCidVerifier({
      fetch: (async (url: string) => new Response(JSON.stringify(url.endsWith("/certs") ? { keys: [jwk] } : { sub: "cid_other" }))) as unknown as typeof fetch,
    });
    expect(await mismatch(await sign())).toBeNull();
  });

  it("picks up a rotated signing key at once, and does not hammer an issuer that is down", async () => {
    const old = await keys();
    let published = [old.jwk];
    let certs = 0;
    let down = false;
    let t = 1_000_000;
    const fake = (async (url: string) => {
      if (url.endsWith("/certs")) {
        certs++;
        if (down) return new Response("", { status: 503 });
        return new Response(JSON.stringify({ keys: published }));
      }
      return new Response(JSON.stringify({ sub: "cid_7c1e" }));
    }) as unknown as typeof fetch;
    const v = createCidVerifier({ fetch: fake, now: () => t });
    expect(await v(await old.sign())).toMatchObject({ cid: "cid_7c1e" });
    // The issuer rotates to a new key, k2: a token signed with it works without waiting out the cache.
    t += 31_000;
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const jwk2 = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k2", use: "sig", alg: "ES256" };
    published = [old.jwk, jwk2];
    const now = Math.floor(Date.now() / 1000);
    const h = Buffer.from(JSON.stringify({ alg: "ES256", typ: "at+jwt", kid: "k2" })).toString("base64url");
    const p = Buffer.from(JSON.stringify({ iss: ISSUER, aud: "architect", sub: "cid_7c1e", iat: now, exp: now + 600 })).toString("base64url");
    const sig = Buffer.from(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(`${h}.${p}`))).toString("base64url");
    const before = certs;
    expect(await v(`${h}.${p}.${sig}`)).toMatchObject({ cid: "cid_7c1e" });
    expect(certs).toBe(before + 1);
    // Garbage kids do not refetch more than once per 30 s.
    const junk = `${Buffer.from(JSON.stringify({ alg: "ES256", typ: "at+jwt", kid: "nope" })).toString("base64url")}.${p}.${sig}`;
    expect(await v(junk)).toBeNull();
    expect(await v(junk + "x")).toBeNull();
    expect(certs).toBe(before + 1);
    // The issuer is down: stale keys keep verifying, and certs is asked at most once per 10 s.
    t += 11 * 60_000;
    down = true;
    const n = certs;
    expect(await v(await old.sign({ jti: "a" }))).toMatchObject({ cid: "cid_7c1e" });
    expect(await v(await old.sign({ jti: "b" }))).toMatchObject({ cid: "cid_7c1e" });
    expect(certs).toBe(n + 1);
    // Never reached at all: fail fast instead of one more request per bearer.
    let tries = 0;
    const cold = createCidVerifier({ fetch: (async () => (tries++, new Response("", { status: 503 }))) as unknown as typeof fetch, now: () => t });
    await expect(cold(await old.sign({ jti: "c" }))).rejects.toThrow();
    await expect(cold(await old.sign({ jti: "d" }))).rejects.toThrow();
    expect(tries).toBe(1);
  });

  it("treats a 401 from the issuer as signed out and a 5xx as unavailable", async () => {
    const { jwk, sign } = await keys();
    const status = (s: number) =>
      (async (url: string) => (url.endsWith("/certs") ? new Response(JSON.stringify({ keys: [jwk] })) : new Response("{}", { status: s }))) as unknown as typeof fetch;
    const token = await sign();
    expect(await createCidVerifier({ fetch: status(401) })(token)).toBeNull();
    await expect(createCidVerifier({ fetch: status(503) })(token)).rejects.toThrow();
    const noKeys = (async () => new Response("{}", { status: 503 })) as unknown as typeof fetch;
    await expect(createCidVerifier({ fetch: noKeys })(token)).rejects.toThrow();
  });
});

describe("architect serve with Cumulus ID owners", () => {
  let dir: string;
  let server: Server;
  let base: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "architect-cid-"));
    const architect = new Architect({ brain: new ScriptedBrain({} as never, []), instruments: [], dataDir: path.join(dir, "data") });
    server = createArchitectServer({ architect, cidOwners: ["william"], cidVerify: verify });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  const get = (token?: string) => fetch(`${base}/v1/runs`, { headers: token ? { authorization: `Bearer ${token}` } : {} });

  it("needs a signed-in owner for /v1", async () => {
    expect((await get()).status).toBe(401);
    expect((await get(STRANGER)).status).toBe(403);
    expect((await get(OWNER)).status).toBe(200);
    expect((await fetch(`${base}/v1/runs?token=${OWNER}`)).status).toBe(200);
  });

  it("serves the sign-in return page", async () => {
    const r = await fetch(`${base}/cid-return.html`);
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("architect://");
  });
});

describe("who a decision or comment is recorded as", () => {
  it("names a signed-in person from the verified profile, not from the request body", () => {
    const cid = { ok: true as const, by: "cid" as const, profile: { cid: "C123", username: "william" } };
    expect(actorName(cid, "Someone Else")).toBe("cid:william via Someone Else");
    expect(actorName(cid, undefined, "api")).toBe("cid:william");
    expect(actorName(cid, "cid:william")).toBe("cid:william");
    expect(actorName({ ok: true, by: "cid", profile: { cid: "C9", email: "a@b.c" } }, "")).toBe("cid:a@b.c");
  });

  it("keeps a machine token's or open server's own label", () => {
    expect(actorName({ ok: true, by: "token" }, "ci-bot")).toBe("ci-bot");
    expect(actorName({ ok: true, by: "open" }, undefined, "api")).toBe("api");
    expect(actorName({ ok: true, by: "open" }, 42, "api")).toBe("api");
    expect(recordedActor(undefined, "  chrome\n  extension ")).toBe("chrome extension");
  });

  it("records the signed-in owner on a comment made through architect serve", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "architect-actor-"));
    const draft = { summary: "s", permissions: [], steps: [{ title: "t", instruction: "i", instruments: [], checkpoint: false }], successCriteria: ["done"] };
    const architect = new Architect({ brain: new ScriptedBrain(draft as never, []), instruments: [], dataDir: path.join(dir, "data") });
    const server = createArchitectServer({ architect, cidOwners: ["william"], cidVerify: verify });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      const run = await architect.start("check the thing");
      const res = await fetch(`${base}/v1/runs/${run.id}/comments`, {
        method: "POST",
        headers: { authorization: `Bearer ${OWNER}`, "content-type": "application/json" },
        body: JSON.stringify({ text: "looks fine", by: "the CFO" }),
      });
      expect(res.status).toBe(201);
      expect(((await res.json()) as { by?: string }).by).toBe("cid:william via the CFO");
    } finally {
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("forever admin and per-person HRVST", () => {
  let dir: string, server: Server, base: string;
  const ADMIN = "cid-token-of-william-0123456789";
  const admable: CidVerifier = async (t) =>
    t === ADMIN ? { cid: "Cwil", email: FOREVER_ADMIN } : t === OWNER ? { cid: "C123", username: "william", email: "w@example.com" } : null;
  beforeAll(async () => {
    const { HrvstCollector } = await import("../src/hrvst/collector.js");
    dir = await mkdtemp(path.join(tmpdir(), "architect-cid2-"));
    const hrvst = new HrvstCollector(path.join(dir, "data"));
    await hrvst.observe({ owner: "C123", note: "owner run", placeLabel: "architect" });
    await hrvst.observe({ owner: "Cother", note: "someone else run", placeLabel: "architect" });
    const architect = new Architect({ brain: new ScriptedBrain({} as never, []), instruments: [], dataDir: path.join(dir, "data"), hrvst });
    // Only "william" (the owner) is listed; the forever admin is admitted regardless.
    server = createArchitectServer({ architect, cidOwners: ["william"], cidVerify: admable });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const h = (t: string) => ({ authorization: `Bearer ${t}` });

  it("/v1/me flags the forever admin", async () => {
    expect(await (await fetch(`${base}/v1/me`, { headers: h(ADMIN) })).json()).toMatchObject({ by: "cid", admin: true, email: FOREVER_ADMIN });
    expect(await (await fetch(`${base}/v1/me`, { headers: h(OWNER) })).json()).toMatchObject({ by: "cid", admin: false });
  });

  it("keys HRVST data by the signed-in person, and lets only the admin act across all", async () => {
    // The owner sees only their own observation.
    const mine = (await (await fetch(`${base}/v1/hrvst`, { headers: h(OWNER) })).json()) as { observations: unknown[]; admin: boolean };
    expect(mine.observations.length).toBe(1);
    expect(mine.admin).toBe(false);
    // A normal owner cannot act across all owners.
    expect((await fetch(`${base}/v1/hrvst?all=1`, { headers: h(OWNER) })).status).toBe(403);
    // The forever admin sees everyone.
    const all = (await (await fetch(`${base}/v1/hrvst?all=1`, { headers: h(ADMIN) })).json()) as { observations: unknown[] };
    expect(all.observations.length).toBe(2);
  });
});
