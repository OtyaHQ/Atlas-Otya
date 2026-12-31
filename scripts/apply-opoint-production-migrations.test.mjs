import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EXPECTED_MIGRATIONS, validateMigrationLedger, verifyMigrationSourceChecksum } from "./apply-opoint-production-migrations.mjs";

const rowsFor = count => EXPECTED_MIGRATIONS.slice(0, count).map(([version, checksum_sha256]) => ({ version, checksum_sha256 }));

test("accepts the observed production prefix through migration 0011", () => {
  assert.equal(validateMigrationLedger(rowsFor(11)), 11);
});

test("accepts the complete reviewed migration chain", () => {
  assert.equal(validateMigrationLedger(rowsFor(17)), 17);
});

test("rejects missing historical migrations before executing forward SQL", () => {
  assert.throws(() => validateMigrationLedger(rowsFor(10)), /missing one or more required migrations 0001–0011/);
});

test("rejects an altered checksum or out-of-order migration row", () => {
  const rows = rowsFor(11);
  rows[8] = { ...rows[8], checksum_sha256: "0".repeat(64) };
  assert.throws(() => validateMigrationLedger(rows), /migration ledger mismatch/);
  assert.throws(() => validateMigrationLedger([rowsFor(10)[0], rowsFor(10)[2]]), /migration ledger mismatch/);
});

test("rejects unexpected extra migration rows", () => {
  const rows = rowsFor(17);
  rows.push({ version: "0018_unreviewed", checksum_sha256: "a".repeat(64) });
  assert.throws(() => validateMigrationLedger(rows), /beyond the reviewed Opoint migration chain/);
});

test("forward migration source files match their reviewed embedded SHA-256 checksums", () => {
  assert.equal(verifyMigrationSourceChecksum("0012_branch_operations_metadata"), true);
  assert.equal(verifyMigrationSourceChecksum("0013_company_governance_compliance"), true);
  assert.equal(verifyMigrationSourceChecksum("0014_journal_branch_scope"), true);
  assert.equal(verifyMigrationSourceChecksum("0015_reconciliation_null_provider_scope"), true);
  assert.equal(verifyMigrationSourceChecksum("0016_customer_receipt_owners"), true);
  assert.equal(verifyMigrationSourceChecksum("0017_operations_control_events"), true);
  assert.ok(readFileSync("backend/schema/migrations/0015_reconciliation_null_provider_scope.sql", "utf8").includes("WHERE provider_code IS NULL"));
  const migration = readFileSync("backend/schema/migrations/0014_journal_branch_scope.sql", "utf8");
  assert.ok(migration.includes("journal_entry_branch_delete_guard"));
});
