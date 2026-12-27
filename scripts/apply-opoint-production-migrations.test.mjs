import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EXPECTED_MIGRATIONS, validateMigrationLedger, verifyMigrationSourceChecksum, validateBranchState } from "./apply-opoint-production-migrations.mjs";

const rowsFor = count => EXPECTED_MIGRATIONS.slice(0, count).map(([version, checksum_sha256]) => ({ version, checksum_sha256 }));

test("accepts the observed production prefix through migration 0011", () => {
  assert.equal(validateMigrationLedger(rowsFor(11)), 11);
});

test("accepts the complete reviewed migration chain", () => {
  assert.equal(validateMigrationLedger(rowsFor(EXPECTED_MIGRATIONS.length)), EXPECTED_MIGRATIONS.length);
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
  const rows = rowsFor(EXPECTED_MIGRATIONS.length);
  rows.push({ version: "9999_unreviewed", checksum_sha256: "a".repeat(64) });
  assert.throws(() => validateMigrationLedger(rows), /beyond the reviewed Opoint migration chain/);
});

test("forward migration source files match their reviewed embedded SHA-256 checksums", () => {
  assert.equal(verifyMigrationSourceChecksum("0012_branch_operations_metadata"), true);
  assert.equal(verifyMigrationSourceChecksum("0013_company_governance_compliance"), true);
  assert.equal(verifyMigrationSourceChecksum("0014_journal_branch_scope"), true);
  for (const [version] of EXPECTED_MIGRATIONS.slice(11)) assert.equal(verifyMigrationSourceChecksum(version), true);
  assert.ok(readFileSync("backend/schema/migrations/0015_reconciliation_null_provider_scope.sql", "utf8").includes("WHERE provider_code IS NULL"));
  const migration = readFileSync("backend/schema/migrations/0014_journal_branch_scope.sql", "utf8");
  assert.ok(migration.includes("journal_entry_branch_delete_guard"));
});


test("accepts a genuinely blank installation without weakening a configured company's branch checks", () => {
  assert.equal(validateBranchState({companies:0,branches:0,active_branches:0,active_primaries:0}), "unprovisioned");
  assert.equal(validateBranchState({companies:1,branches:2,active_branches:1,active_primaries:1}), "provisioned");
  assert.equal(validateBranchState({companies:0,branches:0,active_branches:0}, false), "unprovisioned");
  assert.throws(() => validateBranchState({companies:1,branches:0,active_branches:0,active_primaries:0}), /Primary-branch/);
  assert.throws(() => validateBranchState({companies:1,branches:1,active_branches:1,active_primaries:0}), /Primary-branch/);
  assert.throws(() => validateBranchState({companies:0,branches:1,active_branches:1,active_primaries:1}), /Primary-branch/);
  assert.throws(() => validateBranchState({companies:null,branches:0,active_branches:0,active_primaries:0}), /Invalid/);
});
