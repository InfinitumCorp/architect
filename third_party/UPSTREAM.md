# Vendored: infinitum-crypto (inf512-v1)

- Upstream repository: `InfinitumCorp/infinitum-crypto`, branch `feat/inf512-v1`
  (https://github.com/InfinitumCorp/infinitum-crypto)
- Upstream commit: `6d7b7751354059ee594cf3635e9cdf07780da371`
- Vendored on: 2026-12-05

## What was copied, and where

| Upstream file | In this repo |
|---|---|
| `src/format.ts`, `src/node.ts`, `src/web.ts`, `src/index.ts` | `src/crypto/inf512/` (byte-identical, verified with `cmp`) |
| `vectors/inf512-v1.json` | `src/crypto/inf512/vectors.json` (byte-identical) |
| `README.md` | `third_party/inf512-v1-README.md` (byte-identical) |
| `SECURITY-ENCRYPTION.md` | `third_party/inf512-v1-SECURITY-ENCRYPTION.md` (byte-identical) |

## Why the code lives under `src/` instead of a `third_party/` source directory

The vendored TypeScript is *imported and shipped* by architect (it is compiled into `dist/` by
`tsc -p tsconfig.json`, whose `include` is `src`), so it sits under `src/crypto/inf512/`. The
upstream documentation files live here in `third_party/`. The upstream crate itself has no
runtime dependencies — its only import is `node:crypto` / the WebCrypto global — so no lockfile
or package copy was needed.

## Rules

The files are kept **byte-identical to upstream** so the frozen envelope format and the
known-answer vectors in `vectors/inf512-v1.json` stay meaningful. Do not edit them; change
upstream and re-vendor. A drift-guard test (`test/inf512.test.ts`) fails if the local copies
ever diverge from the recorded upstream commit's content hash.

Never write "AES-512" or "FIPS validated" anywhere; inf512-v1 means **512-bit key material**
(AES-256-GCM, AES-256-XTS consuming two 256-bit halves, HKDF-SHA-512, HMAC-SHA-512).
