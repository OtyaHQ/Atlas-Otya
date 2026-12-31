# V1 maintainability and dependency register

Live Cloudflare binding inventory, 2026-12-31. These are technical names, not new customer-facing brands.

| Resource | Count | Keep / review |
| --- | ---: | --- |
| Workers | 9 | Atlas API + dashboard staging, Quickteller staging ingress, O, OBackup, OEnd, OID, OID staging, Atlas production API (legacy deployment name). |
| D1 | 8 | Six live application or environment databases; two legacy databases bound only to OBackup. |
| R2 | 5 | Three backup buckets, assets bucket, retired media bucket still bound to OEnd. |
| KV | 4 | OID production and staging; OEnd production; O AI. |
| Queues | 4 | O AI jobs and OEnd push, each with its dead-letter queue. |

## Consolidation gates
- OBackup references both legacy authentication and core databases. Confirm portable export, checksum, restore rehearsal, retention, scheduler/app code, then remove backup bindings and archive/delete only after a clean verification window. Do not delete them when they remain bound.
- OEnd still binds the media release bucket. Trace every R2 code path, object retention and old download route; remove obsolete consumers and redeploy before retiring the bucket. Assets are not Worker-bound in this inventory; independently verify public asset delivery and other API consumers.
- Preserve separate production and staging identities and records. Never merge financial data, identity data or environment secrets merely to reduce resource counts.
- Keep dead-letter queues: they provide recoverability and are not duplicates. Do not turn on financial provider execution, AI or paid services merely because available; require an approved purpose, credentials, budget and end-to-end test.
- Publish Atlas only behind authorized company access. The public Otya site remains informational, with no Atlas navigation. Use the same source commit for staging and production, with separate data/configuration and an explicit promotion after checks pass.
- Existing HR employee profiles, departments and assignments remain the canonical personnel data. Direct staff registration uses existing lifecycle and identity services instead of introducing another Worker, database, mailing flow or identity provider.
