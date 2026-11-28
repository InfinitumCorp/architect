# Launch status (28 November 2026)

## Live now

| Surface | Where | State |
| --- | --- | --- |
| Web app | https://rchtch.app | Live, service worker v24, Content-Security-Policy on, Cumulus ID sign-in and sign-up |
| Worker API | https://rchtch.app/v1 | Live, needs a signed-in user (`/v1/health` gives 401 without one) |
| Download page | https://rchtch.app/download | Browsers get a page, the app gets JSON |
| Desktop (Windows) | `Architect-Desktop-0.6.0-win32-x64.zip` | Published and smoke-tested (server starts, a bug-fix run verified 3/3) |
| Privacy policy | https://rchtch.app/privacy | Names the search providers, Langfuse monitoring and Android analytics |
| Android | `android-release.yml` | Pipeline ready, waiting on the upload key (below) |
| Chrome extension | `extension/` | Built, not yet submitted |

Lighthouse on the web app: performance 95, accessibility 100, best practices 100, SEO 100.

## Needs William

These steps create identities or accounts, or accept store terms, so a person does them:

1. **Android upload key.** Create the keystore once, keep it out of git, and add these repo secrets:
   `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`.
   Then run **Actions > Android release**. The signed APK then appears on the download page.
   ```
   keytool -genkeypair -v -keystore architect-upload.jks -alias architect -keyalg RSA -keysize 4096 -validity 10000
   base64 -w0 architect-upload.jks
   ```
2. **Google Play listing.** Create the app in Play Console and upload the signed build.
3. **Chrome Web Store.** Run `npm run extension:zip` and upload `dist/architect-extension-0.6.0.zip`. The build checks the manifest, rejects unused permissions and scans for secrets. Privacy policy URL: `https://rchtch.app/privacy#extension`. Permissions to justify in the listing: `sidePanel` (the panel), `contextMenus` (Send selection / Send this page), `storage` (sign-in and settings), `activeTab` (the page's title for Send this page), `identity` (Cumulus ID sign-in).
4. **Windows code signing.** Without a certificate, SmartScreen warns on first run.
5. **macOS build.** Needs an Apple Developer ID for signing and notarization.
6. **PR #3** ("Complete Conductor browser workflows and add Android client"). It is still open. Decide whether to merge it or close it.

## Keep as is

- `LANGFUSE_CAPTURE_CONTENT` stays off. The privacy policy promises that prompts and replies are never recorded.
- Deploy through **Actions > Deploy**. A local wrangler upload does not work from this machine.
