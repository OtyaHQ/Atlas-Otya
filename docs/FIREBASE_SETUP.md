# Atlas Firebase registration — retained compatibility

Atlas Web is the current private staff workspace and does not require a new Firebase credential. The historical Android registration was inspected on 21 December 2026; retaining it does not constitute a production Android release or push acceptance.

| Field | Existing identifier |
|---|---|
| Firebase display name | Atlas |
| Firebase project ID | `opoint-otya-prod` |
| Android package | `com.otya.opoint` |
| Firebase Android App ID | `1:364659191146:android:159ab2c76deafd5628c913` |

The existing project ID and package name do not change when the display is renamed. Firebase FCM HTTP v1 was enabled, legacy FCM disabled, Android and web registrations existed, and SHA-1/SHA-256 were registered; the actual distribution signing certificate and push delivery remain unverified. Do not enforce App Check until the signed client and production provider have been tested.

Otya's customer Android app is separate, with its own Firebase project and package. See OtyaHQ/OEnd `docs/operations/OTYA_CLIENT_FIREBASE_SETUP.md`. The retired media project is not reused. Do not create duplicate project, account, database, storage or messaging services.

OID owns identity and SMS/email OTP, Atlas owns business data, and Cloudflare hosts the current system. Firebase is optional native messaging and attestation only after consent and acceptance. Use only an approved scoped sending credential in the chosen server-side transport. Never place a private server credential in a mobile configuration, APK, public source or chat. No Firebase credentials were changed by this documentation update.
