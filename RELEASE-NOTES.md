# ARCHITECT — release notes (feat/architect-24h-claude-build)

Status: release candidate for William's review. Not merged, not deployed. See the "Ship checklist" in PROGRESS.md for what is verified and what still needs William.

## Added (Code IDE, Cursor and Grok parity)
- Plan mode: read-only Markdown plan from project passages (`POST /v1/code/plan`).
- Parallel read-only research subagents (`POST /v1/code/subagents`).
- Refactor proposals, rename symbol, generate tests, PR description, find references, Fix with AI, docstrings (all as reviewable proposals through `/v1/code/apply`).
- Merge-conflict listing and AI resolution proposal (`GET /v1/code/git/conflicts`, `POST /v1/code/resolve`).
- Read-only source control: status, branches, log, blame, commit view, working-tree diff, stashes (loopback only).
- Project tools: TODO scan, stats per language, dependency listing, file outline, go to definition, import diagram, ignore-status check, overview, release notes from commits.
- Focused review (`focus`: security, performance, tests).
- Image generation and video generation through a configured provider endpoint (`ARCHITECT_IMAGE_*`, `ARCHITECT_VIDEO_*`). Idle (HTTP 503) until the operator sets the endpoint, model and key. No provider host or key is shipped.
- Project hooks, slash commands, project rules (`.architect/rules`, `.cursor/rules`), user rules, notepads, `@docs`, `@link`, `@codebase`, `@problems`, `@run:<id>`, `@web`.
- Think mode in the model picker.

## Added (security and limits)
- Per-caller request limit on the `/v1` API: 429 with `Retry-After` past 600 requests a minute by default (`ARCHITECT_RATE_LIMIT_PER_MIN`; `off` disables it). Counted only after authentication.

## Added (store launch)
- In-app account deletion (Your data, then Delete account) and a public deletion page at `/account/delete`.
- Privacy page discloses AdMob (Android) and HRVST usage events.
- `docs/play-data-safety.md`, which matches the code.
- Release workflow builds the Android App Bundle (`bundleRelease`). targetSdk 35.
- Sign-in is Cumulus ID only. Amazon Cognito is not offered anywhere; a test enforces this (`test/store-rules.test.ts`).

## Added (HRVST usage collection)
- Official client `web/hrvst-usage.js` (byte-identical to HRVST's `src/collector/hrvst-usage.js`), always on, no opt-in switch. It stays idle until a real HRVST origin is configured; no production host is invented.

## Changed
- Android AdMob: ARCHITECT's in-repo app ID and banner unit. Debug builds use Google TEST IDs. The interstitial uses the official TEST ID, marked TEST.

## Known open items (need William)
- HRVST always-on collection needs a consent gate for App Store 5.1.1/5.1.2 and Google Play review (STORE-LAUNCH-RULES §5). Code not changed.
- `usesCleartextTraffic="true"` in the Android manifest must move to HTTPS-only for release.
- No production HRVST usage origin is set.
- Cumulus ID `provider=google|apple` authorize hint and Apple credentials live in infinitum-nexus, outside this repo.

## Verification
See PROGRESS.md, "Gate round (2026-12-03, 07:15 MSK, 24h session)" and the Ship checklist.
