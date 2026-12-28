# Atlas company sandbox

Atlas is the private, web-only dashboard for business management and staff. Otya Client is Android-only. The corporate website is informational and provides verified downloads; it is not a customer application or a staff dashboard.

## Existing staging environment

The owner-restricted entry point is [atlas-staging.otya.site](https://atlas-staging.otya.site). It uses dedicated staging Atlas and OID services with separate databases. The 28 December 2026 inspection reached Cloudflare Access; authenticated dashboard operations are not yet verified. The staging Atlas database contained no company, membership, branch, product or operational rows. Do not redirect to production or bypass Access to make a demo work.

## Opt-in business sandbox API

The default staging service remains health and identity verification only. The new `STAGING_OPERATIONS_REHEARSAL_ENABLED=true` mode additionally requires the designated `STAGING_REHEARSAL_COMPANY_ID` to match exactly one company with a synthetic ID and slug `otya-sandbox`. It rejects non-synthetic verified OID accounts, mismatched company IDs, and all prohibited provider routes. It permits scoped reads and selected internal business exercises: branch and product management, stock opening, cash account/session exercises, cash session submission/review, quotes and synthetic cash sales. Business rules and role/branch checks remain in the canonical Atlas backend; no direct database manipulation from the dashboard.

Synthetic identities must be verified by the isolated OID service, not supplied by a browser. The owner must use an approved staging session broker or dedicated staging authentication before the sandbox is usable remotely; the outer Access email-code step is not itself an Atlas session. No production OID credentials or OTPs, customer delivery, real provider execution, external AI, agency-record posting or financial settlement may be enabled in this mode. Synthetic internal cash entries and journals are sandbox-only; never treat them as real money.

## Acceptance sequence

1. Restore the authorized staging deployment credential in its approved GitHub secret destination. Build and deploy the exact reviewed release to staging only.
2. Implement and verify the test-only identity sign-in/issue flow behind Cloudflare Access; it must not allow the browser to choose a synthetic identity, obtain a production session or bypass Atlas membership.
3. Provision the designated synthetic company and test membership in the isolated database using an approved audited fixture. Confirm the exact company, database, identity bindings and current schema health. No production data copy.
4. Enable the sandbox mode only after checking the above conditions, and verify the capabilities response. Keep the outbound/provider execution flags false.
5. From a phone, test protected sign-in, membership and branch selection, product creation, stock, simulated cash sale/receipt, shift close, reports and logout. Verify denial of cross-company requests, unrelated identities, and live provider execution. Use fictional operations only. Keep a verified recovery copy of the sandbox before resetting data.

No sandbox deployment or fixture provisioning is claimed by this source change. 
