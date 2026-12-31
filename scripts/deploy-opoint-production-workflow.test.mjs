import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workflow = readFileSync(new URL("../.github/workflows/deploy-api.yml", import.meta.url), "utf8");
const backupStorage = readFileSync(new URL("./verify-backup-r2.sh", import.meta.url), "utf8");
const runner = readFileSync(new URL("./apply-opoint-production-migrations.mjs", import.meta.url), "utf8");

test("production deployment requires manual explicit DEPLOY selection on main", () => {
  assert.ok(workflow.includes("workflow_dispatch:"));
  assert.ok(workflow.includes("default: NO"));
  assert.ok(workflow.includes("- DEPLOY"));
  assert.ok(workflow.includes("github.ref == 'refs/heads/main'"));
  assert.ok(workflow.includes("environment: production"));
});

test("production deployment verifies private R2 backup before SQL migrations and Worker deploy", () => {
  const backup = workflow.indexOf("Export a consistent production D1 snapshot");
  const upload = workflow.indexOf("Upload the snapshot to private R2 and verify its checksum");
  const migrate = workflow.indexOf("Apply only checksum-verified Opoint production migrations 0012 through 0017");
  const deploy = workflow.indexOf("Deploy the private production Worker after backup and schema verification");
  assert.ok(backup >= 0 && upload > backup && migrate > upload && deploy > migrate);
  assert.ok(workflow.includes("OTYAPOINT_BACKUP_CLOUDFLARE_API_TOKEN"));
  assert.ok(workflow.includes("run: bash scripts/verify-backup-r2.sh verify"));
  assert.ok(backupStorage.includes("ACTUAL_SHA256"));
  assert.ok(backupStorage.includes("ACTUAL_BYTES"));
});

test("production workflow never replays Wrangler migration history", () => {
  assert.ok(!workflow.includes("d1 migrations apply"));
  assert.ok(workflow.includes("scripts/apply-opoint-production-migrations.mjs"));
  assert.ok(runner.includes("opoint_schema_migrations"));
  assert.ok(runner.includes("verifyMigrationSourceChecksum"));
  assert.ok(runner.includes("Partial branch metadata exists without migration 0012 ledger evidence"));
  assert.ok(runner.includes("Partial governance schema exists without migration 0013 ledger evidence"));
  assert.ok(runner.includes("Partial journal branch schema exists without migration 0014 ledger evidence"));
  assert.ok(runner.includes("verifyJournalBranchMigration"));
  assert.ok(runner.includes("journal_entry_branch_delete_guard"));
  assert.ok(runner.includes("journal_entry_branch_identity_update_guard"));
  assert.ok(runner.includes("provider-less reconciliation sessions exist"));
  assert.ok(runner.includes("verifyReconciliationNullProviderMigration"));
  assert.ok(runner.includes("idx_reconciliation_company_branch_type_date_without_provider"));
});

test("production deployment keeps payment, provider and AI execution disabled in Worker config", () => {
  const config = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.ok(config.includes('PAYMENT_EXECUTION_ENABLED = "false"'));
  assert.ok(config.includes('PROVIDER_EXECUTION_ENABLED = "false"'));
  assert.ok(config.includes('AI_ENABLED = "false"'));
});


test("private staging dashboard deploy only runs on explicit workflow dispatch from main", () => {
  const staging = readFileSync(new URL("../.github/workflows/deploy-opoint-dashboard-staging.yml", import.meta.url), "utf8");
  assert.ok(staging.includes("workflow_dispatch:"));
  assert.ok(staging.includes("github.event_name == 'workflow_dispatch'"));
  assert.ok(staging.includes("github.ref == 'refs/heads/main'"));
  assert.ok(staging.includes('CONFIRM: ${{ inputs.confirm }}'));
  assert.ok(staging.includes('test "$CONFIRM" = "DEPLOY-STAGING"'));
  assert.ok(staging.includes("oid-staging"));
  assert.ok(!staging.includes("otya-id-staging"));
  assert.ok(staging.includes("CLOUDFLARE_API_TOKEN_STAGING"));
  assert.ok(staging.includes("atlas-api-staging"));
  assert.ok(staging.includes('.result.enabled == false and .result.previews_enabled == false'));
});
