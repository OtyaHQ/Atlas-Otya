# Atlas V1 production recovery operations

This policy extends issue #302 and the existing private Cloudflare D1 → R2
workflow. It neither changes production data nor authorizes a live restore.

- Daily target: 02:17 Africa/Kampala (23:17 UTC) on protected main. GitHub
  schedules may be delayed; review missing runs instead of assuming the target
  is a guaranteed recovery point. Deployment and backup use the same concurrency
  group, without cancelling a running production operation.
- Every scheduled run exports the canonical production D1 database, uploads to
  the existing private R2 bucket, reads the object back and compares its byte
  count and SHA-256. Its verified read-back is then rehearsed using isolated
  in-memory SQLite, including integrity and foreign-key checks and the expected
  V1 sales, staff, receipt, ownership, and cash-control tables.
- Manual backups still allow the owner to request the same rehearsal.
  Do not use an uploaded SQL artifact or a public bucket URL for recovery.
- Backup export uses the dedicated production environment
  `ATLAS_PRODUCTION_D1_BACKUP_TOKEN`. D1 export permission remains account-level;
  the workflow hard-pins the canonical database. Its token is not used for
  deployment and must not be substituted with a shared token. R2 uses the
  existing separate bucket-scoped access key pair. The token expiry preflight
  warns at 14 days or when the provider omits the expiry. Rotate before expiry,
  and verify the replacement with a manual backup including restore rehearsal
  before retiring the superseded credential. Never paste credentials into logs,
  issues, commits or chat.
- Failures surface through GitHub Actions job failure and a sanitized job
  summary. Repository owners must verify Actions failure notifications reach
  their on-call destination and check for absent scheduled runs. The workflow
  does not send SMS, email or external webhooks.
- Restore rehearsal currently supports up to 64 MiB; export permits up to
  512 MiB. A larger backup must not be reported as successfully rehearsed.
  Review a larger isolated recovery path before the rehearsal cap is reached.
- Target recovery point: one day, subject to successful daily backups. Actual
  recovery time and application-level reconciliation must be measured in a
  separate non-production exercise. A successful SQLite rehearsal alone does
  not certify full D1 or application recovery.
- The existing bucket is private. The owner must approve retention and any
  legal preservation requirements before setting a lifecycle rule that deletes
  historical SQL objects. This change does not alter storage lifecycle or
  delete any remote backup.
