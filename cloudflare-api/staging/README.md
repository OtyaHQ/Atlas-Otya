# Historical Opoint staging API prototype

Historical source and schema snapshot for regression tests only. This prototype is not a deployable Worker. The canonical staging source is `backend/src/staging-entrypoint.mjs` with the root `wrangler.opoint-staging.toml`.

## Runtime boundary

- Current Worker: `atlas-api-staging` (historically `opoint-api-staging`)
- D1: `opoint-staging-db`
- Product: `OPOINT`; environment: `staging`
- `PAYMENT_EXECUTION_ENABLED=false`, `PROVIDER_EXECUTION_ENABLED=false`, `AI_ENABLED=false`
- The canonical staging Worker binds only to `oid-staging`, not production identity.

The API covers companies, staff identity, products, inventory, sales, cash, purchasing, expenses, ledger entries, agency operations, payment intents, biller catalog and reconciliation. Provider execution/live money movement is disabled. A payment intent does not prove a provider transaction executed.

## Files

- `src/index.mjs`: exact single-module source deployed to staging on 2026-11-11.
- `snapshots/2026-11-11-current.sql`: schema-only snapshot from staging D1 plus recorded migration history; no business rows.
- The old prototype manifest is retained in Git history, not in the working tree: it targeted the same Worker name with an obsolete database ID.
- `tests/contract.test.mjs`: pure helper contracts.

From repository root:

```sh
node --test cloudflare-api/staging/tests/*.test.mjs
```

## Financial safety

Integer UGX amounts; append-oriented ledger with database guards; unknown provider outcomes remain unresolved until reconciliation. Quickteller Business and InterSwitch Marketplace Routing are separate adapters. Production bindings, secrets, data migration and live payment activation are separate release gates.
