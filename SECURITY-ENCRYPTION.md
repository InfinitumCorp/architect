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
