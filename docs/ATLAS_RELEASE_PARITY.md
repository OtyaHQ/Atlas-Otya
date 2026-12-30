# Atlas dashboard release parity (v1.0.0)

Staging and production are **the same application**, with isolated bindings, identity and data. The production target is a build/release contract, not a claim that production hosting has been provisioned.

| Layer | Staging | Production |
| --- | --- | --- |
| Dashboard Worker | atlas-dashboard-staging | atlas-dashboard (planned, not provisioned) |
| Browser hostname | atlas-staging.otya.site | atlas.otya.site (proposed, not configured here) |
| API | atlas-api-staging | opoint (internal compatibility name) |
| Identity | oid-staging | oid |
| Data | opoint-staging-db (synthetic only) | opoint-prod-db |
| Sign-in | Owner Access JWT to isolated fictional fixture | OID session, membership authorization |
| Payments, provider calls, AI | Disabled | Disabled until separately accepted |

The dashboard configuration consumes one explicit target; the default is staging and any other target is rejected. Both compile the same application. Production API and the staging wrapper use the same canonical API implementation and migration directory. The staging wrapper additionally blocks production subjects, real provider calls and unapproved routes. Do not remove this boundary for visual parity.

## Release checks

The Atlas dashboard environment parity workflow builds both targets without cloud credentials or any deployment. A successful build is not a live cutover. The existing staging deployment explicitly sets the staging target.

Before a production release, verify the production database schema and backup/restore evidence, compare deployed API capabilities to the tested SHA, create a dedicated dashboard-only deployment authority, validate production OID sign-in and membership authorization, and approve private Worker provisioning and the custom-domain route separately. Test anonymous denial, authorized workspace access and rollback before announcing availability. Do not reuse staging keys, copy live data to staging, enable providers, bypass JWT checks, or apply production migrations as part of the dashboard deployment.

Cloudflare inventory reviewed 2026-12-31 Kampala: production dashboard/custom domain absent; production opoint API and oid are private; staging dashboard is private except its owner-protected custom hostname. Existing OEnd service bindings remain unchanged. 

## Live schema reconciliation (read-only)

Production uses the custom checksum ledger `opoint_schema_migrations` through 0015; staging has the same first 15 checksums and two additional entries, 0016_customer_receipt_owners and 0017_operations_control_events. Neither 0016 nor 0017 exists in the current protected main source or migration catalog. Cloudflare schema metadata compared excluding Wrangler bookkeeping shows 229 production and 248 staging objects, no differing definitions among shared objects, and 19 additional staging objects (3 tables, 2 indexes, 14 triggers). Production has no Wrangler bookkeeping table, which is expected for its custom migration runner. Recover and verify the original SQL and checksums from authorized history or release artifacts before proposing a migration. Never manufacture ledger entries or replay staging DDL directly. Production schema migration and private dashboard cutover remain blocked until the release contract is reconciled.
