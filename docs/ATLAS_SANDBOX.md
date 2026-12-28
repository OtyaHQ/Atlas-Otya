# Atlas company sandbox

Atlas is the private, web-only dashboard for business management and staff. Otya Client is Android-only. The corporate website is informational and provides verified downloads; it is not a customer application or a staff dashboard.

## Existing staging environment

The owner-restricted entry point is [atlas-staging.otya.site](https://atlas-staging.otya.site). It uses dedicated staging Atlas and OID services with separate databases. The 28 December 2026 inspection reached Cloudflare Access; authenticated dashboard operations are not yet verified. The staging Atlas database contained no company, membership, branch, product or operational rows. Do not redirect to production or bypass Access to make a demo work.

## Opt-in business sandbox API

The default staging service remains health and identity verification only. The new `STAGING_OPERATIONS_REHEARSAL_ENABLED=true` mode additionally requires the designated `STAGING_REHEARSAL_COMPANY_ID` to match exactly one company with a synthetic ID and slug `otya-sandbox`. It rejects non-synthetic verified OID accounts, mismatched company IDs, and all prohibited provider routes. It permits scoped reads and selected internal business exercises: branch and product management, stock opening, cash account/session exercises, cash session submission/review, quotes and synthetic cash sales. Business rules and role/branch checks remain in the canonical Atlas backend; no direct database manipulation from the dashboard.

Staging-only owner login uses the existing Cloudflare Access application. The private Atlas staging backend independently validates the signed application assertion against its configured issuer, audience and exact authorized owner email. It maps the validated assertion only to the fixed fictional owner; it does not issue production OID credentials or accept a browser-selected identity. The same Atlas dashboard/BFF and canonical business API are used; production uses the normal OID session flow. No production OID credentials or OTPs, customer delivery, real provider execution, external AI, agency-record posting or financial settlement may be enabled in this mode. Synthetic internal cash entries and journals are sandbox-only; never treat them as real money.

## Acceptance sequence

1. Restore the authorized staging deployment credential in its approved GitHub secret destination. Build and deploy the exact reviewed release to staging only.
2. Configure the staging backend's `ATLAS_SANDBOX_ACCESS_ISSUER`, `ATLAS_SANDBOX_ACCESS_AUD`, and `ATLAS_SANDBOX_ACCESS_EMAIL` in the private runtime from the existing Access application and approved policy. Enable `ATLAS_SANDBOX_ACCESS_ENABLED` only with synthetic operations mode, exact company designation, and disabled external provider flags. Verify the Access application JWT, not a client-controlled email header.
3. Provision the designated synthetic company and test membership in the isolated database using an approved audited fixture. Confirm the exact company, database, identity bindings and current schema health. No production data copy.
4. Enable the sandbox mode only after checking the above conditions, and verify the capabilities response. Keep the outbound/provider execution flags false.
5. From a phone, test protected sign-in, membership and branch selection, product creation, stock, simulated cash sale/receipt, shift close, reports and logout. Verify denial of cross-company requests, unrelated identities, and live provider execution. Use fictional operations only. Keep a verified recovery copy of the sandbox before resetting data.

The isolated databases were provisioned with one fictional company, one branch, one synthetic owner and two products; no sales or payment intents. A live dashboard update and signed Access acceptance are not proven by this source change. Do not create a second product or copy production data. 
