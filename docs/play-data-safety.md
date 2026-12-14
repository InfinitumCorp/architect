# Google Play data safety: :\ARCHITECT\ for Android (com.infinitum.architect)

This page matches the code in `android/` and the web app it loads. Update it in the same change as any code that collects or shares more.
Last checked against the code: 3 December 2026.

## Summary

- Data is encrypted in transit (HTTPS to rchtch.app, id.cumuluscloud.app, Amplitude and Google ads). The app also allows cleartext (`usesCleartextTraffic`) so it can reach an :\ARCHITECT\ server on the same phone or network; the hosted service is only used over HTTPS.
- Account deletion: in the app (Your data, then Delete account), and on the web at https://rchtch.app/account/delete. See "Deletion" below.
- Privacy policy: https://rchtch.app/privacy.html, linked on the sign-in screen and in the web app footer.

## Data collected

| Data type | Collected | Shared | Purpose | Optional | Notes |
| --- | --- | --- | --- | --- | --- |
| Email address, name, user ID (Cumulus ID) | Yes | No | Account management, app functionality | No | Sign-in is Cumulus ID (id.cumuluscloud.app); Google and Apple sign-in live inside Cumulus ID. The app holds the token on the device and sends it to the :\ARCHITECT\ server. |
| User content: tasks, files and images you attach, comments | Yes | No | App functionality | No | Sent to the :\ARCHITECT\ server and its AI model provider to run your task. |
| App interactions: screen views and sessions | Yes | No (Amplitude acts as a processor) | Analytics | No | Amplitude Android SDK 1.37.1: screens and sessions only. No form or text capture, no session replay, IP address, city, DMA, location and advertising-ID tracking off. |
| App activity: privacy-filtered usage events | Yes | No | Analytics, app functionality | No | The [HRVST] usage client (event name plus at most 8 small properties; identity and location keys dropped). Idle until a collection origin is configured. See "Consent gate" below. |
| Device or other IDs, app interactions (advertising) | Yes | Yes (Google AdMob) | Advertising | See below | The Google Mobile Ads SDK collects the advertising ID and device data to serve ads. Consent is requested with Google's User Messaging Platform before any ad request. |
| Approximate location, precise location, contacts, photos, microphone, camera, financial info, health | No | n/a | n/a | n/a | The app declares only INTERNET and ACCESS_NETWORK_STATE. |

## Data shared

- Google AdMob: advertising ID, device and interaction data for ads, after UMP consent.
- Nothing is sold. Amplitude and the AI model provider process data on our behalf.

## Security practices

- Encrypted in transit: yes.
- Deletion: yes (below). The Cumulus ID account itself is deleted by emailing the address on the deletion page until the issuer offers a deletion endpoint.
- Backup: `allowBackup="false"`; nothing is backed up.
- Target API: 35. Release is built as an Android App Bundle (`bundleRelease`, see `.github/workflows/android-release.yml`).

## Ads

- AdMob app ID `ca-app-pub-7308175971826620~4710486258`; release banner unit is Architect's own; debug builds use Google TEST units only.
- UMP consent runs before ads load (required in the EEA and UK). Without consent the banner slot stays collapsed.

## Deletion

- In the app: Your data, then Delete account, then confirm. The server erases the person's SCALVS memory, skills, routines, rules, bots, connections, [HRVST] observations and activity trail, and the app signs out.
- Web: https://rchtch.app/account/delete explains the steps and the Cumulus ID deletion request.

## Consent gate (open decision, William)

The [HRVST] usage collection is built in and always on by William's direction. Google Play's User Data policy and App Store 5.1.1/5.1.2 require disclosure and consent for this kind of collection, and App Tracking Transparency where data is used for tracking. Until William decides, the code is unchanged and no new collection without consent was added. A store submission of the Android app (and any iOS or Chrome Web Store build that sends usage events) needs a consent gate in front of `hrvst-usage` before review.
