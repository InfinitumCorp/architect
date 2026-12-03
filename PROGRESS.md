# ARCHITECT 24h build — progress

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
