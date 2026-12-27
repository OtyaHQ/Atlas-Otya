# Atlas deployment and portability
Atlas is private software for Otya's own business. The previous proposal to distribute standalone software to unrelated customer companies was superseded on 21 December 2026 and remains available in Git history. Do not implement unrelated-company provisioning, alternate public staff identities or a multi-tenant SaaS.

Otya's customer-facing product is the separate Otya application in OEnd. The website is informational. Atlas Web is the staff workspace. The existing Cloudflare deployment and business data remain authoritative until a tested migration.

## Supported and planned hosting
- Current: the existing private Cloudflare Worker and D1 business database, coupled to OID only through authenticated contracts.
- Portable rehearsal: the existing SQLite adapter and HTTP/service boundary tests. Preserve the same authorization, constraints, migrations, transaction and idempotency semantics.
- Future: an Otya-operated local/physical server or another host after conformance, backup/restore, reconciliation and cutover tests. PostgreSQL/MySQL support is not claimed until their actual adapters pass the same tests.

Do not create another operational database simply to enable portability. Export consistent snapshots under approved retention; rehearse restores against an isolated host, verify record counts, constraints, foreign keys, integrity and financial reconciliation before switching traffic. Keep old and new hosts from independently accepting financial writes. Protect secrets in the host secret manager.

Offline retail drafts must be marked pending, use an idempotent outbox and reconcile against the authoritative business record. A queued draft never proves a completed payment, receipt, provider transaction or settlement. Provider-dependent services may not function offline. See [local/offline architecture](LOCAL_OFFLINE_RETAIL_ARCHITECTURE.md).
