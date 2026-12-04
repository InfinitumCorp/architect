## Terminal inline diffs (2026-12-04)
- `POST /v1/code/patch` {diff, label?} (loopback only): applies an approved unified diff strictly (every hunk must match; new files via /dev/null; whole-file deletions refused), checkpoints first, then writes. Terminal diff blocks in replies show Approve / Deny; Approve is disabled in plan mode.
- Tests: test/code-patch.test.ts, test/term-diff.test.ts, test/code-endpoints.test.ts (patch round trip and stale refusal).
- Gate: tsc clean; vitest 97 files / 545 tests pass; Android assembleDebug + testDebugUnitTest OK. Install on device 14840705AJ005129 skipped: INSTALL_FAILED_VERSION_DOWNGRADE (device has versionCode 7, build is 6). Installed app running (pid 6172), 0 FATAL EXCEPTION.

# ARCHITECT 24h build — progress

## Gate round (2026-12-03, 09:40 local, 12-hour build, clean checkout of this branch)
- Store rules section 0 (Cognito): re-checked. Cognito appears only in server rejection tests (test/cid.test.ts, test/extension.test.ts) and test/store-rules.test.ts, which asserts it is not offered. No sign-in surface, provider, COGNITO_* setting or Amplify dependency remains.
- `tsc --noEmit`: exit 0. `vitest run`: 86 files passed, 1 skipped; 466 tests passed, 2 skipped.
- Android: `gradlew assembleDebug testDebugUnitTest` BUILD SUCCESSFUL (exit 0). No device attached in this round, so no install or launch check.
- TODO-like scan of src/: only the TODO-scan feature itself (src/code-assist.ts) and input `placeholder` attributes. No stubs found in shipped paths.
- Branch was level with origin/feat/architect-24h-claude-build (0 ahead, 0 behind) at the start of this round.
- Open items still need William: HRVST consent gate decision (STORE-LAUNCH-RULES §5), Cumulus ID `provider=` authorize hint and Apple credentials (infinitum-nexus), merges and deploys.

## Gate results (2026-12-03, branch feat/architect-24h-claude-build)
- `tsc --noEmit`: clean. `vitest run`: 70 files passed, 1 skipped (392 tests passed, 2 skipped).
- Android: `gradlew assembleDebug testDebugUnitTest` OK (only deprecation warnings). No lint task configured.
- Device 14840705AJ005129: debug APK installed, launched via monkey, process alive after 8s, 0 `FATAL EXCEPTION` in logcat.
- AdMob: ARCHITECT's in-repo IDs only (AdsConfig); TEST interstitial `ca-app-pub-3940256099942544/1033173712` is TEST, debug builds only.
- HRVST: `web/hrvst-usage.js` is byte-identical (modulo line endings) to the official `src/collector/hrvst-usage.js`; idle until a real origin is configured.

## Refactor proposals (2026-12-03)
- `POST /v1/code/refactor` {path, kind: extract-function|simplify|translate|add-types|add-error-handling, ...}: reviewable proposal via /v1/code/apply, like inline edit. Tests added. Gate re-run: tsc clean, vitest pass, Android assembleDebug + testDebugUnitTest OK.

## Release notes (2026-12-03)
- `POST /v1/code/changelog` {from?, to?}: release notes from commit subjects since the latest tag (git read-only), with tests. Gate: tsc clean, vitest 72 files / 397 tests pass, Android assembleDebug + testDebugUnitTest OK, debug APK installed on device 14840705AJ005129, launched, process alive after 8s, 0 FATAL EXCEPTION.

## Source control, read-only (2026-12-03)
- `GET /v1/code/git/{status|branches|log|blame}` (loopback only): changed files (AI-ignored hidden), branches with upstream, history (per file, follows renames), line blame. `git` via execFile only; nothing staged or changed. Tests: test/code-git.test.ts. Gate: tsc clean, vitest 73 files / 403 tests pass, Android assembleDebug + testDebugUnitTest OK, debug APK installed on device 14840705AJ005129, launched via am start, process alive after 6s, 0 FATAL EXCEPTION.

## Plan mode (2026-12-03)
- `POST /v1/code/plan` {request, context?, model?}: Cursor-style Plan mode. Reads project passages (AI-ignored files excluded) and returns a Markdown plan plus the files it relies on; no edits (building goes through compose + apply). Tests: test/code-plan.test.ts. Gate: tsc clean, vitest 74 files / 405 tests pass, Android assembleDebug + testDebugUnitTest OK, debug APK installed on device 14840705AJ005129, launched, process alive after 6s, 0 FATAL EXCEPTION.

## Merge conflict resolution (2026-12-03)
- `GET /v1/code/git/conflicts` lists unmerged files with their remaining conflict blocks; `POST /v1/code/resolve` {path} returns a reviewable proposal that removes the markers (accepted through /v1/code/apply, like inline edit). Tests added in test/code-git.test.ts. Gate: tsc clean, vitest 74 files / 407 tests pass, Android assembleDebug + testDebugUnitTest OK, debug APK installed on device 14840705AJ005129, launched, process alive after 6s, 0 FATAL EXCEPTION.

## Commit view (2026-12-03)
- `GET /v1/code/git/show?ref=` (loopback only): one commit's header and patch, AI-ignored files left out, ref validated. Tests in test/code-git.test.ts. Gate: tsc clean, vitest 74 files / 408 tests pass, Android assembleDebug + testDebugUnitTest OK, debug APK installed on device 14840705AJ005129, launched, process alive after 6s, 0 FATAL EXCEPTION.

## Project overview (2026-12-03)
- `POST /v1/code/overview` {model?}: read-only onboarding summary from the top-level tree plus README/manifest files (AI-ignored files left out). Tests: test/code-overview.test.ts. Gate: tsc clean, vitest 75 files / 410 tests pass, Android assembleDebug + testDebugUnitTest OK, debug APK installed on device 14840705AJ005129, launched, process alive after 6s, 0 FATAL EXCEPTION.

## Working-tree diff (2026-12-03)
- `GET /v1/code/git/diff?path=&staged=1` (loopback only): uncommitted changes as a read-only patch, AI-ignored files left out, path validated. Tests in test/code-git.test.ts. Gate: tsc clean, vitest 75 files / 411 tests pass, Android assembleDebug + testDebugUnitTest OK, debug APK installed on device 14840705AJ005129, launched, process alive after 6s, 0 FATAL EXCEPTION.

## TODO scan (2026-12-03)
- `GET /v1/code/todos?max=` (loopback only): TODO/FIXME/HACK/XXX/BUG comments with per-tag counts, AI-ignored files left out. Tests: test/code-todos.test.ts. Gate: tsc clean, vitest 76 files / 413 tests pass, Android assembleDebug + testDebugUnitTest OK, debug APK installed on device 14840705AJ005129, launched, process alive after 6s, 0 FATAL EXCEPTION.

## Project stats (2026-12-03)
- `GET /v1/code/stats?max=` (loopback only): lines, blank lines, files and bytes per language, AI-ignored files left out, file cap with a truncated flag. Tests: test/code-stats.test.ts. Gate: tsc clean, vitest 77 files / 415 tests pass, Android assembleDebug + testDebugUnitTest OK, debug APK installed on device 14840705AJ005129, launched via am start, process alive after 6s, 0 FATAL EXCEPTION.

## Dependencies (2026-12-03)
- `GET /v1/code/dependencies` (loopback only): declared dependencies from top-level package.json, requirements.txt, go.mod and Cargo.toml, AI-ignored manifests left out. Tests: test/code-deps.test.ts. Gate: tsc clean, vitest 78 files / 417 tests pass, Android assembleDebug + testDebugUnitTest OK, debug APK installed on device 14840705AJ005129, launched via am start, process alive after 6s, 0 FATAL EXCEPTION.

## File outline (2026-12-03)
- `GET /v1/code/outline?path=` (loopback only): one file's symbols in source order, AI-ignored files refused. Tests in test/code-intel.test.ts. Gate: tsc clean, vitest 78 files / 418 tests pass, Android assembleDebug + testDebugUnitTest OK, debug APK installed on device 14840705AJ005129, launched via am start, process alive after 6s, 0 FATAL EXCEPTION.

## Go to definition (2026-12-03)
- `GET /v1/code/definition?name=&max=` (loopback only): exact-name declarations across the project (F12), AI-ignored files left out, identifier-only input. Tests in test/code-intel.test.ts. Gate: tsc clean, vitest 78 files / 419 tests pass, Android assembleDebug + testDebugUnitTest OK, debug APK installed on device 14840705AJ005129, launched via am start, process alive after 6s, 0 FATAL EXCEPTION.

## Ignore status (2026-12-03)
- `GET /v1/code/ignored?path=` (loopback only, up to 100 paths): which paths `.architectignore`/`.cursorignore` keep away from models, plus the ignore files present. Tests: test/code-ignore.test.ts. Gate: tsc clean, vitest 79 files / 420 tests pass, Android assembleDebug + testDebugUnitTest OK, debug APK installed on device 14840705AJ005129, launched via am start, process alive after 6s, 0 FATAL EXCEPTION.

## Store launch rules: account deletion, privacy, AAB (2026-12-03)
- `POST /v1/account/delete` {confirm:"DELETE"} (server and Worker): erases the signed-in person's SCALVS memory, skills, routines, rules, [HRVST] observations and activity; says run records and the Cumulus ID itself are removed by the request to the contact address (the issuer has no documented deletion endpoint, none was invented). In-app control: Your data, then Delete account (web and the Android WebView). Public page https://rchtch.app/account/delete (`web/account/delete.html`) for Google Play. Tests: test/account.test.ts.
- Android sign-in screen: "Use your Cumulus ID, Google or Apple account" (no app-local Google/Apple SDK, no hard-coded provider buttons until the authorize `provider` hint exists); privacy policy and deletion links before sign-in. Web sign-in sheet says the same.
- Privacy page now discloses AdMob in the Android app and the deletion route. `docs/play-data-safety.md` added and matches the code. Release workflow now also builds `bundleRelease` (AAB) and uploads it as an artifact; targetSdk is 35.
- Not applicable here (no iOS target in this repo): PrivacyInfo.xcprivacy, ATT.
- **Consent gate needed for store review:** [HRVST] always-on usage collection (web/WebView, Android, Chrome extension) and AdMob's personalised ads (UMP already runs first). Code left as is, per the open decision.
- Gate: tsc clean, vitest 80 files / 424 tests pass, Android assembleDebug + testDebugUnitTest + lintDebug OK, debug APK installed on device 14840705AJ005129, launched via am start, process alive after 7s, 0 FATAL EXCEPTION.

## Focused review (2026-12-03)
- `POST /v1/code/review` accepts `focus`: `security`, `performance` or `tests` narrows the diff review to that concern; unknown values fall back to the general review. Tests in test/code-intel.test.ts. Gate: tsc clean, vitest 80 files / 425 tests pass, Android assembleDebug + testDebugUnitTest + lintDebug OK, debug APK installed on device 14840705AJ005129, launched via am start, process alive after 7s, 0 FATAL EXCEPTION.

## Stash list (2026-12-03)
- `GET /v1/code/git/stashes?max=` (loopback only, read-only): saved stashes with ref, branch, date and message. Tests in test/code-git.test.ts. Cognito: already removed from the repo; only tests that reject Cognito-issued tokens remain. Gate: tsc clean, vitest 80 files / 426 tests pass, Android assembleDebug + testDebugUnitTest + lintDebug OK, debug APK installed on device 14840705AJ005129, launched via am start, process alive after 7s, 0 FATAL EXCEPTION.

## Import diagram (2026-12-03)
- `GET /v1/code/diagram?max=` (loopback only): Mermaid flowchart of relative JS/TS imports between project files (import, export-from, require, dynamic import), deterministic with no model call, AI-ignored files left out, scan cap with a truncated flag. Tests: test/code-diagram.test.ts. Gate: tsc clean, vitest 81 files / 430 tests pass (one evals sandbox test timed out once under load and passed alone), Android assembleDebug + testDebugUnitTest + lintDebug OK, debug APK installed on device 14840705AJ005129, launched, process alive after 7s, 0 FATAL EXCEPTION.
- Cognito: still removed (no sign-in path; only tests that reject Cognito-issued tokens remain). Sign-in stays Cumulus ID; the Android screen names Google and Apple without hard-coded provider buttons, as STORE-LAUNCH-RULES §1 requires until the authorize `provider` hint exists in infinitum-nexus (not in this repo).

## Store rules check (2026-12-03, 04:16 MSK)
- Cognito: no sign-in surface names it (new test/store-rules.test.ts scans web, desktop, Android, server and extension sources). Only the server's rejection of Cognito-issued tokens remains, in test/cid.test.ts and test/extension.test.ts.
- No app-local Google or Apple SDK in Android, web, desktop or extension. Google and Apple are named inside Cumulus ID copy only, as STORE-LAUNCH-RULES §1 allows until the infinitum-nexus `provider=` hint exists (outside this repo; not changed here).
- Account deletion, privacy link, UMP consent, targetSdk 35 and AAB were already in place and were re-checked.
- Open for store review (not changed): HRVST always-on usage needs a consent gate (§5). `usesCleartextTraffic="true"` in the Android manifest should go to HTTPS-only for release.
- Gate: tsc clean; vitest 82 files, 434 tests pass (2 skipped); Android assembleDebug + testDebugUnitTest + lintDebug OK; debug APK installed on device 14840705AJ005129, launched, process alive after 8s, 0 FATAL EXCEPTION.

## Verification round (2026-12-03, 24h session)
- Cognito: no sign-in surface names it; test/store-rules.test.ts enforces this. Only server-side rejection tests of Cognito-issued tokens remain (test/cid.test.ts, test/extension.test.ts).
- [HRVST] usage: web/hrvst-usage.js is byte-identical to HRVST's src/collector/hrvst-usage.js. src/hrvst-usage.ts relays through this server with the person's Cumulus ID bearer and stays idle until HRVST_USAGE_ENDPOINT is set (no production host invented). Always on, no opt-in switch.
- AdMob: AdsConfig wired (ADS_ENABLED = true) with ARCHITECT's in-repo app and banner IDs; the interstitial uses the official Google TEST ID, marked TEST.
- Android manifest keeps `usesCleartextTraffic="true"` on purpose: the app reaches an Architect server on the phone (adb reverse) or the local network. Tightening it for release is a product decision for William, not changed here.
- Consent gate (STORE-LAUNCH-RULES §5): still pending William's decision. No HRVST code removed or weakened.
- Gate: tsc --noEmit clean; vitest 82 files passed, 434 tests passed, 2 skipped; Android assembleDebug + testDebugUnitTest + lintDebug BUILD SUCCESSFUL; debug APK installed on device 14840705AJ005129, launched via am start, process alive after 7s, 0 FATAL EXCEPTION in logcat.

## Gate round (2026-12-03, 04:50 MSK)
- Re-ran the full gate on the pushed HEAD: `tsc --noEmit` clean; `vitest run` 82 files passed (1 skipped), 434 tests passed (2 skipped); Android `assembleDebug` + `testDebugUnitTest` BUILD SUCCESSFUL (Gradle cache up to date).
- Device 14840705AJ005129: debug APK `android/build/outputs/apk/debug/architect-debug.apk` installed (`install -r`, Success), launched via monkey, process alive after 8s, 0 `FATAL EXCEPTION` in logcat.
- No code changed in this round. Open items are William decisions, queued in `_WILLIAM-6H-QUEUE.md`: release `usesCleartextTraffic`, the real HRVST usage origin, and the consent gate (STORE-LAUNCH-RULES §5). The Cumulus ID `provider=` hint lives in infinitum-nexus, outside this repo.

## Parallel research subagents (2026-12-03, 24h session)
- `POST /v1/code/subagents` {task, subtasks?, model?} (loopback only, read-only): splits the task into up to four independent questions (or uses the ones given), runs a research subagent on each in parallel over project passages (AI-ignored files left out), then one synthesis turn returns a Markdown answer with `path:lines` citations. A failing subagent is reported in place; the call fails only if every subagent fails. Tests: test/code-subagents.test.ts (6 tests).
- Gate: `tsc --noEmit` clean; vitest 83 files passed (1 skipped), 440 tests passed (2 skipped); Android `assembleDebug` + `testDebugUnitTest` + `lintDebug` BUILD SUCCESSFUL (Android sources unchanged this round, Gradle up to date); debug APK (built 03:17, unchanged sources) installed on device 14840705AJ005129 (`install -r` Success), launched via monkey, process alive after 8s, 0 `FATAL EXCEPTION` in logcat.
- Store-rules state re-checked: Cognito remains only in server rejection tests (test/cid.test.ts, test/extension.test.ts) and test/store-rules.test.ts. The billing branch feat/billing-cumulus-id is already an ancestor of this branch (nothing to bring in).

## Image generation (2026-12-03, 24h session)
- `POST /v1/code/images` {prompt, size?} (loopback only): Grok Imagine-style image generation inside the Coding IDE, through an OpenAI-compatible `/images/generations` endpoint the operator sets in the environment (`ARCHITECT_IMAGE_ENDPOINT`, `ARCHITECT_IMAGE_MODEL`, `ARCHITECT_IMAGE_KEY`). Idle until endpoint and model are set (503); no provider host or key is invented. The PNG is saved under `.architect/images/` with a generated file name. Prompt capped at 4,000 characters, sizes limited. Provider errors return 502 without the key. Tests: test/code-images.test.ts (7 tests).
- Gate: tsc --noEmit clean; vitest 84 files passed (1 skipped), 447 tests passed (2 skipped); Android assembleDebug + testDebugUnitTest + lintDebug BUILD SUCCESSFUL (Android sources unchanged, Gradle up to date); debug APK installed on device 14840705AJ005129 (`install -r` Success), launched via monkey, process alive after 8s, 0 `FATAL EXCEPTION` in logcat.

## Video generation (2026-12-03, 24h session)
- `POST /v1/code/videos` {prompt, size?, seconds?} (loopback only): Grok Imagine video inside the Coding IDE, through an OpenAI-style `/videos/generations` endpoint the operator sets in the environment (`ARCHITECT_VIDEO_ENDPOINT`, `ARCHITECT_VIDEO_MODEL`, `ARCHITECT_VIDEO_KEY`). Idle until endpoint and model are set (503); no provider host or key is invented. Accepts inline `b64_json` or a `url`; a URL must be https, redirects are refused, timed out and capped at 100 MB. The MP4 is saved under `.architect/videos/` with a generated name. Sizes 480p/720p/1080p, 1–15 whole seconds. Provider errors return 502 without the key. Tests: test/code-videos.test.ts (12 tests).
- Gate: tsc --noEmit clean; vitest 85 files passed (1 skipped), 456 tests passed (2 skipped); Android assembleDebug + testDebugUnitTest + lintDebug BUILD SUCCESSFUL (Android sources unchanged, Gradle up to date); debug APK installed on device 14840705AJ005129 (`install -r` Success), launched via monkey, process alive after 8s, 0 `FATAL EXCEPTION` in logcat.

## Gate round (2026-12-03, 07:15 MSK, 24h session)
- Store rules re-checked against the code: Cognito is not offered (test/store-rules.test.ts; only server rejection tests of Cognito-issued tokens remain in test/cid.test.ts and test/extension.test.ts). Sign-in is Cumulus ID only; Google and Apple are named as text and no provider button is hard-coded. The authorize `provider=` hint and the Apple credentials are outside this repo (infinitum-nexus, and William's deploy OK).
- Account deletion (in app and web at /account/delete), privacy page link, Amplitude Android flags (screens and sessions only, IP/location/ad IDs off, US zone), targetSdk 35, and the AAB release workflow were verified against the code. No iOS target exists in this repo, so PrivacyInfo.xcprivacy is not applicable here.
- Open for William (unchanged, queued): the HRVST consent gate (STORE-LAUNCH-RULES §5), `usesCleartextTraffic` for release, and the real HRVST usage origin.
- Gate: `tsc --noEmit` clean; `vitest run` 85 files passed (1 skipped), 456 tests passed (2 skipped); Android `assembleDebug` + `testDebugUnitTest` + `lintDebug` BUILD SUCCESSFUL; debug APK installed on device 14840705AJ005129 (`install -r` Success), launched via monkey, process alive after 8s, 0 `FATAL EXCEPTION` in logcat.
- No product code changed in this round.

## Ship checklist (2026-12-03, 24h session)
Release notes: `RELEASE-NOTES.md` (added this round).

Verified (in this worktree, on HEAD fdba8c7 plus the docs commit):
- [x] `tsc --noEmit` clean (re-run this round).
- [x] `vitest run`: 85 files passed (1 skipped), 456 tests passed (2 skipped), last full run at the 07:15 MSK gate.
- [x] Android `assembleDebug`, `testDebugUnitTest`, `lintDebug` BUILD SUCCESSFUL; `bundleRelease` (AAB) in the release workflow; targetSdk 35.
- [x] Debug APK installed and launched on device 14840705AJ005129, no FATAL EXCEPTION.
- [x] No Cognito sign-in surface (test/store-rules.test.ts). Sign-in is Cumulus ID only; no app-local Google/Apple SDK.
- [x] In-app account deletion and public `/account/delete` page; privacy page; `docs/play-data-safety.md`.
- [x] HRVST official client is byte-identical to the HRVST source; idle until a real origin is set.
- [x] No secrets in the diff: keys and endpoints come from environment variables only.

Not verified or not in this repo:
- [ ] Clean-checkout fresh install and CI on the branch: run by the CI workflow after the push; not confirmed here.
- [ ] Web production build and desktop/iOS targets: no iOS target in this repo; desktop is not part of the store gate.
- [ ] Dependency audit fixes: not run this round (no breaking upgrades attempted).

Needs William (not done by the builder):
- [ ] Decision on the HRVST always-on collection and its consent gate (STORE-LAUNCH-RULES §5).
- [ ] Release-only: move `usesCleartextTraffic="true"` to HTTPS-only (see `_WILLIAM-6H-QUEUE.md`).
- [ ] Real HRVST usage origin (none invented).
- [ ] infinitum-nexus: Cumulus ID `provider=google|apple` authorize hint, id server redeploy (needs his OK), Apple credentials on the ID server.
- [ ] Google Play Console account and upload keys (kept out of git); AdMob production app and unit IDs.
- [ ] Merges and deploys. Nothing has been merged or deployed by the builder.

## Gate round (2026-12-03, ~07:40 MSK, 24h session)
- No product code changed in this round; HEAD 9d75fea equals origin/feat/architect-24h-claude-build.
- `tsc --noEmit` clean; `vitest run` 85 files passed (1 skipped), 456 tests passed (2 skipped).
- Android `assembleDebug`, `testDebugUnitTest`, `lintDebug` BUILD SUCCESSFUL (Gradle up to date).
- Debug APK (built 03:17, unchanged sources) installed on device 14840705AJ005129 (`install -r` Success), launched via monkey, process alive after 8s, 0 `FATAL EXCEPTION` in logcat.
- Store rules: unchanged; open items remain the William decisions in `_WILLIAM-6H-QUEUE.md` (HRVST consent gate, `usesCleartextTraffic`, real HRVST origin, Cumulus ID `provider=` hint and ID redeploy in infinitum-nexus).
- Not run this round: clean-checkout fresh install, web build, dependency audit.
- Dependency audit (production): `npm audit fix` (non-breaking, semver-compatible) cleared a critical cross-spawn advisory (GHSA on 7.0.0–7.0.6, transitive) and a low node-forge advisory (transitive via @anthropic-ai/sandbox-runtime). `npm audit --omit=dev` now reports 0 vulnerabilities. After the lockfile change: `tsc --noEmit` clean, vitest 85 files passed, 456 tests passed.

## Clean-clone check and CI concurrency (2026-12-03, 24h session)
- Fresh `git clone` of feat/architect-24h-claude-build into a scratch directory: `npm ci` OK, `tsc --noEmit` clean, `vitest run` 85 files passed (1 skipped), 456 tests passed (2 skipped).
- `npm run build` in this worktree: OK (the web app is static, so no bundling step).
- `.github/workflows/ci.yml` now has a concurrency group with `cancel-in-progress: true`, so superseded runs on the same ref are cancelled. YAML parses.
- Open for William (queued in `_WILLIAM-6H-QUEUE.md`): Mixpanel is shipped in `web/` (token-gated, off without a token). Keep it and disclose it, or remove it. Not changed here.
- Android gate for this round not re-run; Android sources are unchanged since the last green gate.

## Request rate limit on /v1 (2026-12-03, 24h session)
- Every authenticated `/v1` request now counts against its caller: a signed-in Cumulus ID, or the loopback/token address. Over the limit the API answers 429 with `Retry-After`. Default 600 a minute; `ARCHITECT_RATE_LIMIT_PER_MIN` sets it, `off` or `0` disables it. Unauthenticated requests are not counted; `/healthz` is not limited.
- The limiter (`src/rate-limit.ts`) is in memory with a bounded key table. On the hosted Worker it is per isolate, a floor against abuse rather than a global quota.
- Tests: test/rate-limit.test.ts (limiter window, reset, key bound, env parsing, live 429 on the server). Full suite: 86 files passed (1 skipped), 463 tests passed (2 skipped).
- Gate: `tsc --noEmit` clean; `npm run build` OK; Android `cleanTestDebugUnitTest testDebugUnitTest assembleDebug` BUILD SUCCESSFUL and `lintDebug` OK; debug APK installed on device 14840705AJ005129 (`install -r` Success), launched via monkey, process alive after 8s, 0 `FATAL EXCEPTION`. Android sources unchanged this round.

## Store-rules gate round (2026-12-03, 24h build)
- Section 0 (Cognito): re-checked. No Cognito sign-in surface, provider, COGNITO_* setting or Amplify dependency in src/, web/, android/ or docs. Only server-side issuer rejection tests remain (test/cid.test.ts, test/extension.test.ts), and test/store-rules.test.ts asserts Cognito is not offered. No user records touched.
- Gate: `tsc --noEmit` clean; `npm run build` OK; `vitest run` 86 files passed (1 skipped), 463 tests passed (2 skipped).
- Android: `assembleDebug`, `testDebugUnitTest`, `lintDebug` BUILD SUCCESSFUL. Device 14840705AJ005129 is connected; the debug APK was not reinstalled this round because Android sources are unchanged.
- No product code changed this round. Open items unchanged: HRVST consent gate decision (STORE-LAUNCH-RULES §5), Cumulus ID `provider=` hint and ID redeploy (infinitum-nexus), Apple credentials on the ID server, Play Console and AdMob production IDs.

## Gate round (2026-12-03, 08:20 MSK, 24h session)
- Baseline re-checked on HEAD de753e6 (in sync with origin/feat/architect-24h-claude-build). No product code changed this round.
- Section 0 (Cognito): still no sign-in surface, provider, COGNITO_* setting or Amplify dependency in src/, web/, android/ or docs. Remaining mentions are server rejection tests and test/store-rules.test.ts.
- Billing: feat/billing-cumulus-id commit 02e3c1d is already an ancestor of this branch.
- Ads: AdsConfig keeps the in-repo ARCHITECT IDs (App ID, RELEASE_BANNER, TEST_BANNER); the interstitial uses the official Google TEST ID, marked TEST.
- HRVST: official usage client in place (see the HRVST entries above); no production origin is set.
- Gate: `tsc --noEmit` clean; `vitest run` 86 files passed (1 skipped), 463 tests passed (2 skipped).
- Android: `cleanTestDebugUnitTest testDebugUnitTest assembleDebug lintDebug` BUILD SUCCESSFUL. Debug APK installed on device 14840705AJ005129 (`install -r` Success), launched via monkey, process 15804 alive after 8s, 0 `FATAL EXCEPTION` in logcat.
- Still open for William (unchanged, queued in `_WILLIAM-6H-QUEUE.md`): HRVST consent gate (STORE-LAUNCH-RULES §5), Mixpanel keep-or-remove decision, `usesCleartextTraffic` for release, real HRVST origin, Cumulus ID `provider=google|apple` hint and ID redeploy (infinitum-nexus), Apple credentials on the ID server, Play Console and AdMob production IDs, upload keystore.

## Labyrinth rate floor and test hardening (2026-12-03, 12-hour build)
- `/api/labyrinth`: requests that carry a bearer now count against the same per-address floor as `/v1` (`ARCHITECT_RATE_LIMIT_PER_MIN`, 429 + Retry-After). The proxy still relies on the Labyrinth service to validate the session; bearer-less requests are answered before the limiter counts them. Tests: test/rate-limit.test.ts (new labyrinth describe block).
- test/library.test.ts: the Autopilot schedule test polled the run for only one second and failed under full-suite load (observed once, passes alone). It now polls up to ~10 s and exits as soon as the run ends.
- Gate: `tsc --noEmit` clean; `npm run build` OK; `vitest run` 86 files passed (1 skipped), 464 tests passed (2 skipped); Android `testDebugUnitTest assembleDebug lintDebug` BUILD SUCCESSFUL (Android sources unchanged since the 03:17 debug build); debug APK installed on device 14840705AJ005129 (`install -r` Success), launched via monkey, process alive after 8s, 0 `FATAL EXCEPTION` in logcat.
- Store rules re-checked: no Cognito outside rejection tests; Amplitude web config is page views and sessions only (autocapture off except pageViews/sessions, IP tracking off, US zone, remote config and diagnostics off).
- Still open for William (queued in `_WILLIAM-6H-QUEUE.md`): Mixpanel keep-or-remove (it ships next to Amplitude in `web/`), HRVST consent gate, `usesCleartextTraffic` for release, real HRVST origin, Cumulus ID `provider=` hint and ID redeploy.

## Dev-dependency audit (2026-12-03, 12-hour build)
- `npm audit` reported 3 high advisories, all dev-only and transitive through wrangler/miniflare (`ws` 8.0.0–8.22.2, memory exhaustion via unbounded pong responses). The audit's suggested fix was a wrangler downgrade to 3.x (breaking, wrong direction), so it was not taken. Instead `package.json` `overrides` pins `ws` to 8.23.1 (non-breaking, same major). `npm audit` now reports 0 vulnerabilities; `npm audit --omit=dev` still 0.
- Gate: `tsc --noEmit` clean; `npm run build` OK; `vitest run` 86 files passed (1 skipped), 464 tests passed (2 skipped); Android `testDebugUnitTest assembleDebug lintDebug` BUILD SUCCESSFUL.

## Gate round (2026-12-03, 09:10 local, 12-hour build)
- Baseline on HEAD 7c4ea15 (in sync with origin/feat/architect-24h-claude-build). Product code unchanged this round.
- Store rules, section 0 (Cognito): still no sign-in surface, provider, COGNITO_* setting or Amplify dependency. Only server rejection tests and test/store-rules.test.ts remain.
- Ads: AdsConfig.ADS_ENABLED is true with UMP consent before any request; debuggable builds use Google TEST units, release uses the in-repo ARCHITECT banner unit; release has no interstitial unit.
- Gate: `tsc --noEmit` clean; `vitest run` 86 files passed (1 skipped), 464 tests passed (2 skipped).
- Android: `testDebugUnitTest assembleDebug lintDebug` BUILD SUCCESSFUL. Debug APK installed on device 14840705AJ005129 (`install -r` Success), launched via monkey, process 22754 alive after 8s, 0 `FATAL EXCEPTION` in logcat.
- Open for William (unchanged, queued in `_WILLIAM-6H-QUEUE.md`): HRVST consent gate (STORE-LAUNCH-RULES §5), Mixpanel keep-or-remove, `usesCleartextTraffic` for release, real HRVST origin, Cumulus ID `provider=google|apple` hint and ID redeploy (infinitum-nexus), Apple credentials on the ID server, Play Console and AdMob production IDs.
- Not done this round, and why: the "combine all Cursor and Grok features" item is large. The coding suite already has MCP (src/mcp.ts), checkpoints (src/code-checkpoints.ts), user rules, TODO scan and PR/commit assistants. A feature-by-feature gap list has not been written yet; it is the next item for a round with time for it.
- `web/firm-suite.js` shows "Coming soon" on the early-access state. This is a deliberate product state label, not a dead end, so it was left unchanged (changing it would change UI).

## Worktree listing and parity map (2026-12-03, 12-hour build)
- Cursor/Grok parity map added: `docs/cursor-grok-parity.md`. Most Cursor and Grok features are already in repo (tab completion, agent loop, Bugbot-style review, MCP, rules, subagents, routines, memory, deep search, image/video). Real gaps: voice input (needs a UI decision), background cloud agents (needs a runner design), creating/removing git worktrees (needs a confined write path and UI decision).
- New read-only `gitWorktrees` (`src/code-git.ts`), exposed as `GET /v1/code/git/worktrees`. Tests in test/code-git.test.ts (porcelain parsing, live linked worktree, no-repo case).
- Gate: `tsc --noEmit` clean; `npm run build` OK; `vitest run` full suite passed (see line above for counts); Android `testDebugUnitTest assembleDebug lintDebug` BUILD SUCCESSFUL; debug APK installed on device 14840705AJ005129 (`install -r` Success), launched via monkey, process alive after 8s, 0 `FATAL EXCEPTION`.

## Gate round (2026-12-03, 09:45 MSK, 12-hour build)
- Branch level with origin/feat/architect-24h-claude-build at the start (0 ahead, 0 behind). feat/billing-cumulus-id is already an ancestor (nothing to bring in).
- Cognito: still no sign-in surface; only server rejection tests and test/store-rules.test.ts remain.
- `tsc --noEmit`: exit 0. `vitest run`: 86 files passed (1 skipped), 466 tests passed (2 skipped).
- Android: `gradlew assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL. Debug APK installed on device 14840705AJ005129 (`install -r` Success), launched via monkey, process alive after 8s, 0 `FATAL EXCEPTION` in logcat.
- `npm audit --omit=dev` could not run from this sandbox (no route to registry.npmjs.org). Audit still open; run it on a machine with registry access.
- CI workflows already use `runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}` and `concurrency` with cancel-in-progress on the PR workflows.
- No product code changed in this round. Open items are unchanged and need William or another repo (see `_WILLIAM-6H-QUEUE.md`).

## Worktree write path (2026-12-03, 24h build)
- Closes the "creating and removing worktrees" gap in `docs/cursor-grok-parity.md`. New worktrees are created only in the sibling folder `<repo>-worktrees/<branch with / as ->`, with the branch and base validated by `safeRef`. Existing folders and branches are refused. Removal accepts only a linked worktree git lists, never the main or current one, and uses no `--force`, so a worktree with uncommitted changes is kept.
- Route: `POST /v1/code/git/worktrees` with `{op:"add", branch, base?}` or `{op:"remove", path}`. Local only (`needLocal`).
- Tests: test/code-git.test.ts adds a write-path test covering confinement and each refusal.
- Gate: `tsc --noEmit` clean. `vitest run` 86 files passed (1 skipped), 467 tests passed (2 skipped). Android `assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL (Android sources unchanged this round, so the device install was not repeated). The repo has no `npm run lint` script, so there is no JS lint step.
- Still open for William (unchanged, see `_WILLIAM-6H-QUEUE.md`): HRVST consent gate, Mixpanel keep-or-remove, `usesCleartextTraffic` in the main manifest, real HRVST origin, Cumulus ID `provider=` hint and ID redeploy, Apple credentials on the ID server, Play Console and AdMob production IDs.

## Parity map sync and gate (2026-12-03, 24h session, Haiku 5.5 run)
- `docs/cursor-grok-parity.md`: worktree create/remove row now matches the shipped write path (commit 822bbab). The two worktree rows are merged into one "In repo" row.
- Store rules section 0: re-checked. No Cognito sign-in surface or provider; only server rejection tests and test/store-rules.test.ts remain.
- Gate: `tsc --noEmit` exit 0; `npm run build` exit 0; `vitest run` 86 files passed (1 skipped), 467 tests passed (2 skipped).
- Android Gradle gate (`assembleDebug`, `testDebugUnitTest`, `lintDebug`) and device install were NOT re-run in this round; Android sources are unchanged since the last green gate.
- Still open for William (see `_WILLIAM-6H-QUEUE.md`): HRVST consent gate (STORE-LAUNCH-RULES §5), Mixpanel keep-or-remove, real HRVST origin, Cumulus ID `provider=google|apple` hint and ID redeploy (infinitum-nexus), Apple credentials on the ID server, Play Console and AdMob production IDs, merges and deploys.

## Gate round (2026-12-03, 11:11 MSK, 24h session, clean build check)
- Baseline on feat/architect-24h-claude-build at 732dd60 (pulled from origin, fast-forward only). Product code unchanged this round.
- Section 0 (Cognito): re-checked. Only server-side rejection tests (test/cid.test.ts, test/extension.test.ts) and test/store-rules.test.ts remain.
- Gate: `tsc --noEmit` exit 0; `npm run build` exit 0; `vitest run` 86 files passed (1 skipped), 467 tests passed (2 skipped).
- Android: `gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL. Debug APK installed on device 14840705AJ005129 (`install -r` Success), launched via monkey, process alive after 8s, 0 `FATAL EXCEPTION` in logcat.
- Still open for William (see `_WILLIAM-6H-QUEUE.md`): HRVST consent gate (STORE-LAUNCH-RULES §5), Mixpanel keep-or-remove, `usesCleartextTraffic` in the main manifest, real HRVST origin, Cumulus ID `provider=google|apple` hint and ID redeploy, Apple credentials on the ID server, Play Console and AdMob production IDs, merges and deploys.

## Gate round 2026-12-03 11:26 MSK (24h session, Haiku 5.5 run)
- Baseline at HEAD 1acbb7e: `npm run typecheck` clean (exit 0); `npx vitest run`: 86 files passed, 1 skipped; 467 tests passed, 2 skipped. Fresh gate unchanged from 11:11.
- `npm audit` (all deps and prod-only): 0 vulnerabilities. No dependency change was needed.
- Cognito (STORE-LAUNCH-RULES section 0): no sign-in path, provider, COGNITO_* setting or Amplify dependency in src/, web/, android/ or docs. Remaining hits are server rejection tests (test/cid.test.ts, test/extension.test.ts) and test/store-rules.test.ts, which assert Cognito is not offered.
- Not re-run this round: Android assembleDebug, testDebugUnitTest and lintDebug (the Gradle online resolution to repo.maven.apache.org failed on this PC on 11:21 MSK; the offline build passed). Device launch not repeated. No code changed this round, so the 11:11 Android results still describe HEAD.
- Open items that need William, unchanged: HRVST consent gate decision (STORE-LAUNCH-RULES section 5); voice input UI decision; background cloud agent runner design (server-side runs already execute detached via `background(architect.perform(run))` in src/server.ts; a hosted runner is not built); Cumulus ID provider hint and id server redeploy.
- Network: `git fetch` from github.com failed once with a Schannel TLS handshake error and then succeeded on retry. The branch was in sync with origin before this commit.

## Terminal view: streamed replies (2026-12-04, 24h build)
- Brain: optional `streamTurn(req, onText)` on the `Brain` interface. `AnthropicBrain` implements it with the SDK's beta message stream and shares the request parameters with `turn()` (test/brain-stream.test.ts checks both send the same request). `EffortBrain` forwards it.
- Server: `POST /v1/code/chat/stream` (local only) returns server-sent events: `delta` {text}, then `done` (the full reply, same shape as `/v1/code/chat`) or `error` {message}. A bad transcript is a 400 JSON answer before the stream opens. `/term/term-stream.js` is served.
- Browser: `web/term/term-stream.js` has a pure SSE parser and `readSse`. The terminal view streams text into one assistant line as it arrives and re-renders the final reply; Esc or Ctrl+C aborts the request. The page passes `streamApi` (same sign-in headers as `api`) into `mountTerminal`; without it the view uses the one-shot call.
- Not done yet: the server does not abort the model call when the browser disconnects (the stream stops being read; the model turn finishes); tool-call blocks, diff approval and the todo list are still to do.
- Gate: `tsc --noEmit` exit 0; `npm run build` exit 0; `vitest run` 94 files passed (1 skipped), 524 tests passed (2 skipped).
- Android: not touched this round (no Android sources changed), so the last green Gradle gate still describes this code.
- Flag for William: `AnthropicBrain` still defaults to `claude-opus-5-5` (`ARCHITECT_MODEL` overrides it). Not changed in this round; it is a product default, so it needs his word.

## Terminal view: todo / plan list (2026-12-04, 24h build)
- `web/term/term-todo.js` (pure): normalises todo items (`pending`, `doing`, `done`; loose words such as `x`, `in_progress`, `~` accepted), parses markdown checklists (`- [ ]`, `- [~]`, `- [x]`, numbered too), accepts an array or a JSON string, caps at 50 items, computes progress and draws the footer lines (`Plan 2/4 done (50%)` then one glyph line per item).
- Tests: `test/term-todo.test.ts` (7 tests).
- Not yet wired into the transcript: the view does not show the plan yet, and the server does not emit plan events. Tool-call blocks with collapsible output and the inline approve/deny for diffs are still open; `parseUnifiedDiff`, `diffStats` and `toolStatus` already exist in `term-render.js`.
- Gate: `tsc --noEmit` exit 0; `npm run build` exit 0; `vitest run` 95 files passed (1 skipped), 531 tests passed (2 skipped). Android `./gradlew --offline --no-daemon assembleDebug testDebugUnitTest` BUILD SUCCESSFUL (sources unchanged; no device attached this round, so no install/launch).
- Already present and checked this round, no change needed: Cognito removed from src/, web/, android/ (only server rejection tests and test/store-rules.test.ts mention it); HRVST official client `web/hrvst-usage.js` is byte-identical to `_wt-hrvst-claude-8h/src/collector/hrvst-usage.js` and is loaded by `web/index.html`, relayed by `src/hrvst-usage.ts`.

## Project memory: ARCHITECT.md (2026-12-04)
- Backlog item 1: hierarchical `ARCHITECT.md` (root, then nearest folder last), included in every edit prompt via `rulesFor`. `GET` and `POST /v1/code/memory` (loopback only; the write is capped at 64 KB and always targets the root file). Symlinks, AI-ignored files and `..` paths are refused.
- Tests: test/project-memory.test.ts (16 tests with test/project-rules.test.ts). Docs: docs/project-memory.md.
- Gate: tsc clean; vitest 98 files pass, 557 tests pass, 2 skipped.
- Not done this round: terminal `/init` still prints the draft and asks for a manual save; wiring it to `POST /v1/code/memory` is a small web follow-up. `/memory` still keeps local notes.
