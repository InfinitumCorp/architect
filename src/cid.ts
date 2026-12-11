/**
 * Cumulus://ID on the Architect API.
 *
 * People sign in with Cumulus://ID (OIDC issuer https://id.cumuluscloud.app/realms/cumulus) and
 * call /v1 with its access token as a Bearer. The server verifies the token offline against the
 * issuer's JWKS (ES256, `typ: at+jwt`, `iss`, `aud` = "architect", `exp`), then asks the issuer's
 * userinfo whether the session is still live (sign-out takes effect at once) and that it names the
 * same `sub`. The person is keyed by `sub` (the cid). It admits the people listed in
 * ARCHITECT_CID_OWNERS (cid, username, handle or email, comma separated). ARCHITECT_API_TOKEN
 * stays for machines (scripts, MCP, the desktop app's own local server), never for people.
 *
 * CID_ISSUER points at another issuer, e.g. a mirror.
 */
export const DEFAULT_CID_ISSUER = "https://id.cumuluscloud.app/realms/cumulus";
export const CID_CLIENT = "architect";

/**
 * The forever admin for Infinitum products. william@cumuluscloud.app is always admitted to any
 * Architect server that accepts Cumulus://ID, and is always marked admin — independent of
 * ARCHITECT_CID_OWNERS, which no configuration can override. (An override list for tests only.)
 */
export const FOREVER_ADMIN = "william@cumuluscloud.app";

/** True when the Cumulus://ID profile is a forever admin (by email identity). */
export function isForeverAdmin(profile: CidProfile | null, admins: readonly string[] = [FOREVER_ADMIN]): boolean {
  return isCidOwner(profile, admins.map((a) => a.toLowerCase()));
}

export interface CidProfile {
  cid: string;
  username?: string;
  handle?: string;
  email?: string;
  /** False when the issuer says the email address was never confirmed (absent: not stated). */
  emailVerified?: boolean;
  name?: string;
}

export type CidVerifier = (token: string) => Promise<CidProfile | null>;

export const cidIssuer = (env: Record<string, unknown>): string =>
  (typeof env.CID_ISSUER === "string" && /^https:\/\//.test(env.CID_ISSUER) ? env.CID_ISSUER : DEFAULT_CID_ISSUER).replace(/\/+$/, "");

/** ARCHITECT_CID_OWNERS: who may use this server, lower-cased. Empty means nobody signs in with Cumulus ID. */
export const cidOwners = (value: unknown): string[] =>
  typeof value === "string" ? value.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean) : [];

export function isCidOwner(profile: CidProfile | null, owners: readonly string[]): boolean {
  if (!profile) return false;
  const lower = (list: Array<string | undefined>) => list.filter(Boolean).map((s) => String(s).toLowerCase());
  const ids = lower([profile.cid, profile.username, profile.handle, profile.email]);
  // An email address in the list is never matched by a handle, which a person can type freely.
  const forEmail = lower([profile.cid, profile.username, profile.email]);
  // Nor by an address the issuer says is unconfirmed: anyone can sign up claiming an owner's email
  // (and an issuer that uses emails as usernames carries the same unconfirmed address there).
  return owners.some((o) => (/^[^@\s]+@[^@\s]+$/.test(o) ? profile.emailVerified !== false && forEmail.includes(o) : ids.includes(o)));
}

const JWT = /^[A-Za-z0-9_-]{2,4000}\.[A-Za-z0-9_-]{2,4000}\.[A-Za-z0-9_-]{2,400}$/;
const CID = /^cid_[A-Za-z0-9_-]{1,64}$/;

async function hash(token: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

const b64urlBytes = (text: string): Uint8Array<ArrayBuffer> => {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};
const b64urlJson = (text: string): Record<string, unknown> => JSON.parse(new TextDecoder().decode(b64urlBytes(text))) as Record<string, unknown>;

type Jwk = { kty?: string; crv?: string; x?: string; y?: string; kid?: string; use?: string };

/**
 * Verify a Cumulus://ID ES256 JWT against a JWKS: signature, `typ`, `iss`, `aud`, `exp`/`nbf`.
 * Returns the claims, or null when anything does not hold.
 */
export async function verifyCidJwt(
  token: string,
  opts: { issuer: string; audience: string; typ: "at+jwt" | "JWT"; keys: readonly Jwk[]; now?: number },
): Promise<Record<string, unknown> | null> {
  if (!JWT.test(token)) return null;
  const [h, p, sig] = token.split(".") as [string, string, string];
  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  try {
    header = b64urlJson(h);
    claims = b64urlJson(p);
  } catch {
    return null;
  }
  if (header.alg !== "ES256" || String(header.typ ?? "JWT").toLowerCase() !== opts.typ.toLowerCase()) return null;
  const jwk = opts.keys.find((k) => k.kty === "EC" && k.crv === "P-256" && (!header.kid || k.kid === header.kid) && (!k.use || k.use === "sig"));
  if (!jwk?.x || !jwk.y) return null;
  try {
    const key = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, b64urlBytes(sig), new TextEncoder().encode(`${h}.${p}`));
    if (!ok) return null;
  } catch {
    return null;
  }
  const now = Math.floor((opts.now ?? Date.now()) / 1000);
  const skew = 60;
  if (claims.iss !== opts.issuer) return null;
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(opts.audience)) return null;
  if (typeof claims.exp !== "number" || claims.exp + skew <= now) return null;
  if (typeof claims.nbf === "number" && claims.nbf - skew > now) return null;
  if (typeof claims.sub !== "string" || !CID.test(claims.sub)) return null;
  return claims;
}

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

/**
 * Checks an access token: offline against the JWKS, then the issuer's userinfo. Answers are cached
 * briefly (by the token's hash, never the token) so a busy web app does not ask the issuer on every
 * poll; a revoked session stops working within `ttlMs`.
 */
export function createCidVerifier(
  opts: { issuer?: string; audience?: string; fetch?: typeof fetch; ttlMs?: number; max?: number; now?: () => number } = {},
): CidVerifier {
  const issuer = (opts.issuer ?? DEFAULT_CID_ISSUER).replace(/\/+$/, "");
  const oidc = `${issuer}/protocol/openid-connect`;
  const audience = opts.audience ?? CID_CLIENT;
  const doFetch = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const now = opts.now ?? (() => Date.now());
  const ttl = opts.ttlMs ?? 60_000;
  const max = opts.max ?? 500;
  const cache = new Map<string, { profile: CidProfile | null; until: number }>();
  let jwks: { keys: Jwk[]; until: number; at: number } | null = null;
  // A failed fetch is remembered briefly: while the issuer is down, every JWT-shaped bearer
  // (even garbage) would otherwise cost one more request to it.
  let failedAt = -Infinity;
  const FAIL_MS = 10_000;
  /** An unknown kid (the issuer rotated its key) refetches, at most this often. */
  const REFRESH_MS = 30_000;
  const keys = async (refresh = false): Promise<Jwk[]> => {
    const t = now();
    if (jwks && jwks.until > t && !(refresh && t - jwks.at >= REFRESH_MS)) return jwks.keys;
    if (t - failedAt < FAIL_MS) {
      if (jwks) return jwks.keys; // keep using what we had
      throw new Error("Cumulus ID JWKS is unavailable (retrying shortly)");
    }
    try {
      const r = await doFetch(`${oidc}/certs`, { headers: { accept: "application/json" } });
      if (!r.ok) throw new Error(`Cumulus ID JWKS answered ${r.status}`);
      const body = (await r.json()) as { keys?: unknown };
      jwks = { keys: Array.isArray(body.keys) ? (body.keys as Jwk[]) : [], until: t + 10 * 60_000, at: t };
      return jwks.keys;
    } catch (err) {
      failedAt = t;
      if (jwks) return jwks.keys; // signatures still check offline against the keys we last saw
      throw err;
    }
  };
  /** The kid a token names, when its key is not among those we hold. */
  const unknownKid = (token: string, held: Jwk[]): boolean => {
    try {
      const kid = b64urlJson(token.split(".")[0]!).kid;
      return typeof kid === "string" && !held.some((k) => k.kid === kid);
    } catch {
      return false;
    }
  };
  return async (token) => {
    if (!JWT.test(token)) return null;
    const key = await hash(token);
    const hit = cache.get(key);
    if (hit && hit.until > now()) return hit.profile;
    let profile: CidProfile | null = null;
    try {
      let held = await keys();
      if (unknownKid(token, held)) held = await keys(true);
      const claims = await verifyCidJwt(token, { issuer, audience, typ: "at+jwt", keys: held, now: now() });
      if (claims) {
        const r = await doFetch(`${oidc}/userinfo`, { headers: { authorization: `Bearer ${token}`, accept: "application/json" } });
        if (r.ok) {
          const p = (await r.json()) as Record<string, unknown>;
          if (p.sub === claims.sub) {
            profile = {
              cid: claims.sub as string,
              username: str(p.preferred_username) ?? str(p.username),
              handle: str(p.handle),
              email: str(p.email),
              emailVerified: typeof p.email_verified === "boolean" ? p.email_verified : p.email_verified === "false" ? false : undefined,
              name: str(p.name),
            };
          }
        } else if (r.status >= 500) {
          throw new Error(`Cumulus ID answered ${r.status}`);
        }
      }
    } catch (err) {
      // The issuer is unreachable: don't cache, and say so instead of "not signed in".
      throw new CidUnavailable(err instanceof Error ? err.message : String(err));
    }
    if (cache.size >= max) cache.delete(cache.keys().next().value as string);
    cache.set(key, { profile, until: now() + ttl });
    return profile;
  };
}

export class CidUnavailable extends Error {}

export type Access =
  | { ok: true; by: "token" | "cid" | "open"; profile?: CidProfile; admin?: boolean }
  | { ok: false; status: 401 | 403 | 502 | 503; error: string };

/**
 * Who may call /v1: the machine token, or a Cumulus ID listed as an owner.
 * `open` lets a local server with neither configured stay open (as `architect serve` always has).
 */
export async function checkAccess(
  given: string,
  opts: {
    apiToken?: string;
    owners: readonly string[];
    verify: CidVerifier;
    tokenMatches: (given: string, token: string) => boolean | Promise<boolean>;
    open?: boolean;
    /** The forever admins, always admitted and flagged admin. Defaults to the Infinitum forever admin. */
    admins?: readonly string[];
  },
): Promise<Access> {
  const { apiToken, owners, verify } = opts;
  const admins = opts.admins ?? [FOREVER_ADMIN];
  if (!apiToken && !owners.length) {
    return opts.open ? { ok: true, by: "open" } : { ok: false, status: 503, error: "This server has no ARCHITECT_CID_OWNERS (or ARCHITECT_API_TOKEN) yet." };
  }
  if (!given) return { ok: false, status: 401, error: "Sign in with Cumulus ID." };
  if (apiToken && (await opts.tokenMatches(given, apiToken))) return { ok: true, by: "token" };
  if (!owners.length) return { ok: false, status: 401, error: "Sign in with Cumulus ID." };
  let profile: CidProfile | null;
  try {
    profile = await verify(given);
  } catch {
    return { ok: false, status: 502, error: "Cumulus ID can't be reached right now. Try again shortly." };
  }
  if (!profile) return { ok: false, status: 401, error: "Sign in with Cumulus ID." };
  const admin = isForeverAdmin(profile, admins);
  // The forever admin is always admitted, even when ARCHITECT_CID_OWNERS does not list them.
  if (!admin && !isCidOwner(profile, owners)) return { ok: false, status: 403, error: "This Cumulus ID doesn't have access to this Architect server." };
  return { ok: true, by: "cid", profile, admin };
}

/** The bearer a request carries: Authorization header, else ?token= (EventSource and <img> can't set headers). */
export const presentedToken = (authorization: string | null | undefined, url: URL): string =>
  authorization?.replace(/^Bearer\s+/i, "").trim() || url.searchParams.get("token") || "";

/** The header the Worker uses to tell its Durable Object who the verified caller is (never taken from a client). */
export const ACTOR_HEADER = "x-architect-actor";

/**
 * Who to record for a decision, approval or comment. A Cumulus ID person is named from their verified
 * profile: a request body may not sign someone else's name. Its own label (a client such as
 * "chrome-extension") is kept only as where the person acted from. A machine token or an open local
 * server has no person to name, so its label stands.
 */
export function actorName(access: Access | undefined, claimed: unknown, fallback?: string): string | undefined {
  const p = access?.ok && access.by === "cid" ? access.profile : undefined;
  return recordedActor(p ? `cid:${p.username || p.email || p.cid}`.slice(0, 80) : undefined, claimed, fallback);
}

/** The name to record given the verified person (if any) and the label a request claims. */
export function recordedActor(verified: string | undefined, claimed: unknown, fallback?: string): string | undefined {
  const label = typeof claimed === "string" && claimed.trim() ? claimed.trim().replace(/\s+/g, " ").slice(0, 40) : undefined;
  if (!verified) return label ?? fallback;
  return label && label !== verified ? `${verified} via ${label}`.slice(0, 120) : verified;
}
