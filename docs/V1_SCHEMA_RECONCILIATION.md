# V1 schema reconciliation

Both migrations 0016 and 0017 were already applied in staging (in both the application and Wrangler migration ledgers). Their stored SHA-256 checksums match exactly the original source files from both integrated retail branches. Production remains at 0015. The staging tables for receipt ownership, cash control events and expense review events had zero rows at inspection. No live data was modified.

Restore these exact migrations and catalog hashes to main, without importing the partially divergent feature branches. The production release runner checks for partial schemas and duplicate transfer keys and verifies every new schema object afterward. Existing backup-first deployment gates remain mandatory. The migrations do not activate payment execution or the unreleased retail UI. Full feature promotion requires staging validation.

Do not replay 0016 or 0017 against staging; Wrangler already tracks both. Do not manually change checksums, remove the migration ledger, or roll the staging database backwards.
