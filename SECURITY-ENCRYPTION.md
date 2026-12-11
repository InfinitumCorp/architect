# Security: inf512-v1 encryption in :\\ARCHITECT\\

**There is no "AES-512".** In architect, *inf512-v1* means **512-bit key material**: a 64-byte
(512-bit) master key, AES-256-GCM for records, AES-256-XTS (which consumes the 512-bit key as two
256-bit halves) plus HMAC-SHA-512 for files, and HKDF-SHA-512 / HMAC-SHA-512 / SHA-512 throughout.
The primitives are the vendored reference library (`src/crypto/inf512/`, byte-identical to
`InfinitumCorp/infinitum-crypto` @`6d7b775`, see `third_party/UPSTREAM.md`) — nothing here is hand-rolled.

## What is covered

| Data at rest | Where it lives | Algorithm | Binding (`info` string) |
|---|---|---|---|
| Run documents (`run.json`) | `<dataDir>/runs/<id>/run.json` | GCM | `inf512-v1|architect|run|<runId>` |
| Event logs (`events.jsonl`) | one base64 envelope per line | GCM | `…|events|<runId>` |
| Evidence & attachments (screenshots ≥ 16 B, handoff files) | `runs/<id>/evidence/…`, attachments | XTS+HMAC | `…|file|<runId>/<relPath>` |
| Agent memory facts | `memory/facts.json` | GCM | `…|memory|facts` |
| [HRVST] observation silo | `hrvst/observations.json` | GCM | `…|hrvst|observations` |
| SCALVS skills | `skills/skills.json` | GCM | `…|skills|skills` |
| Activity trail | `activity/activity.json` | GCM | `…|activity|activity` |
| Routines | `routines/routines.json` | GCM | `…|routines|routines` |
| Bots | `bots/bots.json` | GCM | `…|bots|bots` |
| Connections registry | `connections/connections.json` | GCM | `…|connections|connections` |
| Autopilot schedules | `schedules.json` | GCM | `…|schedules|schedules` |
| Saved Scores (library) | `scores/<name>.json` | GCM | `…|scores|<name>` |
| Coding-IDE checkpoints | `<workspace>/.architect/checkpoints/<cp>.json` | GCM | `…|checkpoints|<cpId>` |

All of this is local-disk state written by CLI runs, `architect serve` and the desktop app.
The envelope format is frozen: `"INF5"|1|alg|kdf|flags|salt|nonce-or-tweak|ct|tag-or-mac`
(alg 1 = GCM, alg 2 = XTS+HMAC), with known-answer vectors vendored at
`src/crypto/inf512/vectors.json` and enforced by tests.

## Master key

- `INF512_MASTER_KEY` environment variable — exactly **64 bytes**, encoded as **128 hex characters
  or base64**. Malformed values fail loudly rather than silently storing plaintext.
- Generate one with `openssl rand -base64 64 | tr -d '\n'` or `randomMaster()` from
  `architect/crypto/atrest`. **Never commit a key.** One key per deployment; per-user/org/device
  separation means separate deployments hold separate keys.
- Subkeys are derived per envelope: HKDF-SHA-512(master, fresh random 32-byte salt, info), so
  compromise of any one envelope's salt leaks nothing about another.
- Files ≥ 16 bytes are sealed with XTS+HMAC using a deterministic 16-byte tweak derived from the
  record id path; smaller blobs use GCM (XTS needs a full block).
- Rotation: re-set `INF512_MASTER_KEY`; new writes use the new key, old envelopes remain readable
  only while the key that made them is set. There is no automated re-wrap daemon yet — rotating a key
  on a data directory means re-saving or keeping both keys available during a migration window.

## Migration of pre-existing plaintext

Reading accepts both plaintext and INF5 envelopes everywhere: legacy files are read as plaintext,
migrate naturally the next time they are rewritten, and events logs are detected per line (a line
starting `{` is legacy JSON). No migration flag needs to be run. Sealed-but-tampered data **fails
loudly** — an envelope that does not authenticate throws; it is never silently parsed as plaintext.

## When no master key is configured

Behaviour is unchanged: everything works exactly as before, in plaintext, and **one warning** is
logged per process pointing at `INF512_MASTER_KEY`. Architect does not refuse to start without
secrets today, so the fallback stays quiet after the first line.

## What is deliberately NOT covered (honest scope)

- **Hosted stores** (`src/stores/supabase.ts`, Durable Objects in the Worker): runs/events/files in
  Supabase are protected by schema isolation + service-role-only RPC functions, not by inf512-v1
  envelopes yet. Sealing them requires distributing master keys into Worker secrets and is not done.
- **Browser storage** (web app): `localStorage` UI preferences and the tab-lifetime
  `sessionStorage` Cumulus ID token are outside this scheme; browsers have no device keystore here.
- **Transport**: TLS/OIDC traffic between clients, server, Supabase and HRVST is not touched.
- **Searchable fields**: goals, prompts and file names are encrypted whole; no field-level indexing
  or search over ciphertext is provided. Encrypted-at-rest fields cannot be queried by content in SQL.
- **Android / desktop shells**: this repo's Node core encrypts its own state; `android/` Java code and
  Electron `desktop/main.cjs` do not add keystore integration yet.
- **Settings** (`settings.json`, one geo boolean), caches of public data (`geosite.dat`), and
  third-party internals (Playwright profiles under run workspaces carry their own browser state).
- Not FIPS validated. Nothing here should be described as "AES-512".

## Verification

`test/inf512.test.ts` covers: known-answer vectors from the frozen shared vectors (GCM, XTS raw and
enveloped, HKDF, HMAC, SHA-512, Argon2id, negative cases), vendor drift guard (byte-identical hashes
vs upstream commit), node↔WebCrypto parity, AtRest seal/open round-trips through every real store
class, tamper (flipped byte → must fail), wrong-key and wrong-record binding rejection, migration of
legacy plaintext, and the keyless fallback (plaintext out, one warning).

## Related

Reference format details: `third_party/inf512-v1-SECURITY-ENCRYPTION.md` (upstream verbatim).
House rollout rules live in the inf512 work definition in the workspace root.

---

## Appendix: PR reference primitives (src/inf512)

# Encryption at rest and in transit payloads: inf512-v1

**512-bit key material: AES-256-XTS (512-bit key) + SHA-512 / HKDF-SHA-512.** There is no "AES-512"; the cipher
is AES-256. All primitives come from Node `node:crypto` (OpenSSL). Code: `src/inf512/`.

## Design
- **Master key**: 64 random bytes (512 bits), supplied via `INF512_MASTER_KEY` (base64 or hex) or `INF512_KEY_FILE`.
  Keys are never committed, logged or written by Architect. Generate one with `openssl rand -base64 64`.
- **Subkeys**: HKDF-SHA-512, random 32-byte salt per object, `info = "inf512-v1|architect|<purpose>|<id>"`.
- **Records** (JSON stores, run state, events, checkpoints, Supabase run/event payloads): AES-256-GCM, fresh
  96-bit nonce, AAD binds format/product/purpose/id/algorithm.
- **Files/blobs** (run evidence, screenshots, handoff files): AES-256-XTS per 4096-byte sector, 16-byte tweak = sector
  index, 512-bit key (two halves, equal halves rejected). XTS is not authenticated, so each file carries
  **HMAC-SHA-512** (separate HKDF key) over header and ciphertext, verified in constant time before decryption.
- **Envelope**: `"INF5" | version | alg | salt | nonce/length | ciphertext | tag`.
- Test vector: IEEE 1619 AES-256-XTS vector (`test/inf512.test.ts`).

## What is covered
Memory, activity, agent skills, bots, connections, routines, schedules, saved library scores, HRVST observations, code
checkpoints, local run store (`run.json`, `events.jsonl` per-line, evidence files), and the Supabase run store
(whole run/event as one envelope; only routing columns the SQL functions need — id, status, createdAt, type, time — stay clear;
evidence files sealed).

## Migration
Reads accept legacy plaintext and return it unchanged; the next write seals it. Nothing is deleted or lost. With no
master key configured, data is stored as before (plaintext) — **encryption is only active when a key is set**.
If data is encrypted and the key is missing or wrong, reads fail loudly rather than returning garbage.

## Not covered (honest limits)
- No key configured = no encryption. Key rotation and OS-keystore integration are not implemented (supply the key via
  your platform keystore/secret manager into the env).
- Cloudflare Durable Object storage (`src/stores/durable.ts`) relies on Cloudflare's own encryption at rest.
- Browser extension / web / Android client prefs (`chrome.storage`, `localStorage`, `SharedPreferences`: mode, agent,
  Cumulus ID session) are not yet sealed; no Android Keystore wiring.
- Geo toggle settings file and the project files you edit in the workspace are left as plain files by design.
- Network transport relies on TLS; payloads to model providers must be plaintext to be useful.
- Memory-safety: keys live in process memory while running. A compromised host with the key can read the data.
- Passwords (Argon2id) are not handled here; Architect delegates sign-in to Cumulus ID.
