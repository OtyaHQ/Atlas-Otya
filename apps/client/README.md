# Historical Atlas Android staff-client foundation

This is **not Otya Client and not a current public release target**. The public customer app is maintained in OtyaHQ/OEnd at `apps/otya-client`. Atlas Web is the private staff workspace; its consolidated source lives in OtyaHQ/OEnd at `apps/oweb`. The public website is informational.

The historical Flutter staff client is retained for regression and migration work only. Its package and class names are compatibility identifiers and should not be rebranded by global replacement. Do not publish a second staff client, reuse staff permissions for customers, or distribute it to unrelated tenant companies.

## Security and integration
- API gateway: https://api.otya.site/v1; canonical Atlas routes `/v1/atlas/*` require verified release. Historical `/v1/opoint/*` remains compatibility.
- OID verifies identity, and Atlas authorizes company membership, branch, work area, role and financial permissions on the server.
- Long-lived credentials do not belong in browser storage, source or logs. Android uses secure platform storage; logout revokes the refresh session when reachable.
- Historical staff phone verification remains gated by server capability and active membership. Customer phone proof uses the separate gated OID onboarding flow.
- No client is the authoritative ledger. Offline drafts require idempotency and explicit pending/unknown status until server reconciliation.
- The former staff hostname is not a verified live application. See [phone acceptance](../../docs/PHONE_ACCEPTANCE.md).

## Development only
Use the toolchain pinned by this repository's CI. Run Flutter dependency resolution, analysis and tests for regression when explicitly working on this folder; do not regenerate package IDs, signing keys or publish an APK as part of a display-name cleanup.
