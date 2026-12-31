#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
const API_TOKEN = process.env.CLOUDFLARE_API_TOKEN;
const CONFIG = "wrangler.toml";
const DATABASE_ID = "06ded416-1ae9-4f28-b50a-d408317ad60c";
const DATABASE_NAME = "opoint-prod-db";

import { EXPECTED_MIGRATIONS } from "../backend/schema/migration-catalog.mjs";
export { EXPECTED_MIGRATIONS };

function fail(message) {
  throw new Error(message);
}

export function validateMigrationLedger(rows) {
  if (!Array.isArray(rows)) fail("D1 migration ledger response is invalid");
  if (rows.length > EXPECTED_MIGRATIONS.length) {
    fail("D1 has migration rows beyond the reviewed Opoint migration chain");
  }
  for (let i = 0; i < rows.length; i += 1) {
    const expected = EXPECTED_MIGRATIONS[i];
    const row = rows[i];
    if (row?.version !== expected[0] || row?.checksum_sha256 !== expected[1]) {
      fail("D1 migration ledger mismatch at position " + (i + 1) + "; refusing to execute further SQL");
    }
  }
  if (rows.length < 11) {
    fail("Production D1 is missing one or more required migrations 0001–0011; stop for manual reconciliation");
  }
  return rows.length;
}

export function verifyMigrationSourceChecksum(version) {
  const entry = EXPECTED_MIGRATIONS.find(([name]) => name === version);
  if (!entry || ![
    "0012_branch_operations_metadata",
    "0013_company_governance_compliance",
    "0014_journal_branch_scope",
    "0015_reconciliation_null_provider_scope",
    "0016_customer_receipt_owners",
    "0017_operations_control_events",
  ].includes(version)) {
    fail("Only reviewed forward migration sources 0012 through 0017 can be checksum-verified here");
  }
  const path = {
    "0012_branch_operations_metadata": "backend/schema/migrations/0012_branch_operations_metadata.sql",
    "0013_company_governance_compliance": "backend/schema/migrations/0013_company_governance_compliance.sql",
    "0014_journal_branch_scope": "backend/schema/migrations/0014_journal_branch_scope.sql",
    "0015_reconciliation_null_provider_scope": "backend/schema/migrations/0015_reconciliation_null_provider_scope.sql",
    "0016_customer_receipt_owners": "backend/schema/migrations/0016_customer_receipt_owners.sql",
    "0017_operations_control_events": "backend/schema/migrations/0017_operations_control_events.sql",
  }[version];
  const sql = readFileSync(path, "utf8");
  const marker = version === "0012_branch_operations_metadata"
    ? "-- Checksum covers the DDL/backfill above and excludes this ledger insert."
    : version === "0013_company_governance_compliance"
      ? "-- Checksum covers the DDL above and excludes this migration-ledger insert."
      : version === "0014_journal_branch_scope"
        ? "-- Checksum covers the DDL/backfill above and excludes this migration-ledger insert."
        : "-- Checksum covers the DDL above and excludes this migration-ledger insert.";
  const ddl = sql.split(marker)[0];
  if (ddl === sql || createHash("sha256").update(ddl, "utf8").digest("hex") !== entry[1]) {
    fail("Reviewed migration source checksum does not match " + version);
  }
  if (!sql.includes("VALUES ('" + version + "', '" + entry[1] + "'")) {
    fail("Migration source ledger insert does not match the reviewed checksum for " + version);
  }
  return true;
}

function queryEndpoint() {
  return "https://api.cloudflare.com/client/v4/accounts/" + ACCOUNT_ID +
    "/d1/database/" + DATABASE_ID + "/query";
}

async function query(sql) {
  const response = await fetch(queryEndpoint(), {
    method: "POST",
    headers: {
      Authorization: "Bearer " + API_TOKEN,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ sql }),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || body?.success !== true || !Array.isArray(body?.result?.[0]?.results)) {
    const safeErrors = (body?.errors ?? []).map(item => item.message).filter(Boolean).join("; ");
    fail("Production D1 query failed (" + response.status + ")" + (safeErrors ? ": " + safeErrors : ""));
  }
  return body.result[0].results;
}

function executeMigration(version) {
  const file = {
    "0012_branch_operations_metadata": "backend/schema/migrations/0012_branch_operations_metadata.sql",
    "0013_company_governance_compliance": "backend/schema/migrations/0013_company_governance_compliance.sql",
    "0014_journal_branch_scope": "backend/schema/migrations/0014_journal_branch_scope.sql",
    "0015_reconciliation_null_provider_scope": "backend/schema/migrations/0015_reconciliation_null_provider_scope.sql",
    "0016_customer_receipt_owners": "backend/schema/migrations/0016_customer_receipt_owners.sql",
    "0017_operations_control_events": "backend/schema/migrations/0017_operations_control_events.sql",
  }[version] || null;
  if (!file) fail("Only the reviewed Opoint production migrations 0012 through 0017 may be run here");
  const result = spawnSync("npx", [
    "--yes", "wrangler@4.173.1", "d1", "execute", DATABASE_NAME,
    "--remote", "--yes", "--file", file, "--config", CONFIG,
  ], {
    env: process.env,
    encoding: "utf8",
    timeout: 10 * 60 * 1000,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) fail("Wrangler could not execute " + version + ": " + result.error.message);
  if (result.status !== 0) {
    fail("Wrangler failed while applying " + version + "; inspect the verified backup before recovery");
  }
}


// A valid schema may precede first-owner setup. Never seed a company, branch,
// membership or fake ledger entries here. An existing business must still have
// exactly one active primary branch; an uninitialized database must be empty.
export function validateProductionBranchState(row) {
  const fields = ["company_count", "branch_count", "branch_companies", "active_branches", "active_primaries", "operational_records"];
  if (!row || fields.some(key => !Number.isSafeInteger(row[key]) || row[key] < 0)) {
    fail("Production Atlas company state is unavailable or malformed");
  }
  if (row.company_count === 0 && fields.every(key => row[key] === 0)) return "uninitialized";
  if (row.company_count === 1 && row.branch_companies === 1 &&
      row.branch_count >= row.active_branches && row.active_branches >= 1 &&
      row.active_primaries === 1) return "initialized";
  fail("Production Atlas company or primary branch state requires manual reconciliation");
}

async function verifyBranchMigration() {
  const rows = await query("SELECT " +
    "EXISTS(SELECT 1 FROM pragma_table_info('branches') WHERE name='is_primary') AS primary_column," +
    "EXISTS(SELECT 1 FROM sqlite_master WHERE type='index' AND name='branches_one_active_primary_per_company') AS primary_index," +
    "EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='branch_primary_status_guard') AS primary_guard");
  const row = rows[0];
  if (!row || Number(row.primary_column) !== 1 ||
      Number(row.primary_index) !== 1 || Number(row.primary_guard) !== 1) {
    fail("Migration 0012 ledger row exists but one or more required branch schema guards are missing");
  }
  const branchRows = await query("SELECT " +
    "(SELECT COUNT(*) FROM companies) AS company_count," +
    "(SELECT COUNT(*) FROM branches) AS branch_count," +
    "(SELECT COUNT(DISTINCT company_id) FROM branches) AS branch_companies," +
    "(SELECT COUNT(*) FROM branches WHERE status='ACTIVE') AS active_branches," +
    "(SELECT COUNT(*) FROM branches WHERE status='ACTIVE' AND is_primary=1) AS active_primaries," +
    "(SELECT COUNT(*) FROM staff_memberships)+(SELECT COUNT(*) FROM sales)+(SELECT COUNT(*) FROM journal_entries)+" +
    "(SELECT COUNT(*) FROM journal_lines)+(SELECT COUNT(*) FROM audit_events)+(SELECT COUNT(*) FROM products)+" +
    "(SELECT COUNT(*) FROM stock_movements)+(SELECT COUNT(*) FROM business_expenses) AS operational_records");
  const state = validateProductionBranchState(branchRows[0]);
  console.log("Verified Atlas company state: " + state + ".");

}

async function verifyGovernanceMigration() {
  const rows = await query("SELECT " +
    "EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='governance_documents') AS documents," +
    "EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='company_legal_profiles') AS legal_profiles," +
    "EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='compliance_obligations') AS obligations," +
    "EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='compliance_obligation_events') AS obligation_events," +
    "EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='governance_document_independent_reviewer_guard') AS reviewer_guard," +
    "EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='compliance_filed_obligation_guard') AS filing_guard");
  const row = rows[0];
  if (!row || ["documents","legal_profiles","obligations","obligation_events","reviewer_guard","filing_guard"]
    .some(key => Number(row[key]) !== 1)) {
    fail("Migration 0013 ledger row exists but one or more governance schema guards are missing");
  }
}

async function verifyJournalBranchMigration() {
  const rows = await query("SELECT " +
    "EXISTS(SELECT 1 FROM pragma_table_info('journal_entries') WHERE name='branch_id') AS branch_column," +
    "EXISTS(SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_journal_company_branch_created') AS branch_index," +
    "EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='journal_entry_branch_company_insert') AS insert_guard," +
    "EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='journal_entry_branch_company_update') AS update_guard," +
    "EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='journal_entry_branch_delete_guard') AS delete_guard," +
    "EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='journal_entry_branch_identity_update_guard') AS identity_update_guard");
  const row = rows[0];
  if (!row || ["branch_column","branch_index","insert_guard","update_guard","delete_guard","identity_update_guard"].some(key => Number(row[key]) !== 1)) {
    fail("Migration 0014 ledger row exists but one or more journal branch schema controls are missing");
  }

  const integrity = await query("SELECT " +
    "(SELECT COUNT(*) FROM journal_entries e JOIN sales s ON s.company_id=e.company_id AND s.id=e.source_id WHERE e.source_type='RETAIL_SALE' AND (e.branch_id IS NULL OR e.branch_id<>s.branch_id)) AS retail_mismatches," +
    "(SELECT COUNT(*) FROM journal_entries e JOIN stock_movements sm ON sm.company_id=e.company_id AND sm.id=e.source_id JOIN inventory_locations il ON il.company_id=sm.company_id AND il.id=sm.location_id WHERE e.source_type='OPENING_STOCK' AND (e.branch_id IS NULL OR e.branch_id<>il.branch_id)) AS stock_mismatches," +
    "(SELECT COUNT(*) FROM journal_entries e WHERE e.branch_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM branches b WHERE b.company_id=e.company_id AND b.id=e.branch_id)) AS invalid_branch_references");
  const check = integrity[0];
  if (!check || Number(check.retail_mismatches) !== 0 ||
      Number(check.stock_mismatches) !== 0 || Number(check.invalid_branch_references) !== 0) {
    fail("Journal branch backfill or company ownership verification failed");
  }
}

async function verifyReconciliationNullProviderMigration() {
  const rows = await query("SELECT " +
    "EXISTS(SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_reconciliation_company_branch_type_date_without_provider') AS no_provider_index");
  if (!rows[0] || Number(rows[0].no_provider_index) !== 1) {
    fail("Migration 0015 ledger row exists but the provider-less reconciliation uniqueness index is missing");
  }
  const duplicates = await query("SELECT COUNT(*) AS groups FROM (" +
    "SELECT company_id,branch_id,reconciliation_type,business_date FROM reconciliation_sessions " +
    "WHERE provider_code IS NULL GROUP BY company_id,branch_id,reconciliation_type,business_date HAVING COUNT(*) > 1)");
  if (!duplicates[0] || Number(duplicates[0].groups) !== 0) {
    fail("Provider-less reconciliation records still contain duplicate branch/type/date keys");
  }
}

// These names are derived from the exact existing staging migration sources.
// Before any application, refuse partial schema or duplicate transfer keys.
const FORWARD_OBJECTS = Object.freeze({
  "0016_customer_receipt_owners": [
    [
      "table",
      "customer_receipt_owners"
    ],
    [
      "index",
      "idx_customer_receipt_owner_subject"
    ],
    [
      "trigger",
      "customer_receipt_owner_insert_guard"
    ],
    [
      "trigger",
      "customer_receipt_owners_immutable"
    ],
    [
      "trigger",
      "customer_receipt_owners_retained"
    ]
  ],
  "0017_operations_control_events": [
    [
      "table",
      "cash_session_control_events"
    ],
    [
      "trigger",
      "cash_session_control_insert_guard"
    ],
    [
      "trigger",
      "cash_session_control_apply"
    ],
    [
      "trigger",
      "cash_session_control_no_update"
    ],
    [
      "trigger",
      "cash_session_control_no_delete"
    ],
    [
      "table",
      "expense_review_events"
    ],
    [
      "trigger",
      "expense_review_insert_guard"
    ],
    [
      "trigger",
      "expense_review_apply"
    ],
    [
      "trigger",
      "expense_review_no_update"
    ],
    [
      "trigger",
      "expense_review_no_delete"
    ],
    [
      "trigger",
      "expense_reviewed_record_no_update"
    ],
    [
      "trigger",
      "expense_record_authority_guard"
    ],
    [
      "index",
      "stock_transfer_one_movement_per_side"
    ],
    [
      "trigger",
      "stock_transfer_movement_guard"
    ]
  ]
});
async function countMigrationObjects(version) {
  const names = FORWARD_OBJECTS[version];
  const predicate = names.map(([type,name]) => "(type='"+type+"' AND name='"+name+"')").join(" OR ");
  const rows = await query("SELECT COUNT(*) AS total FROM sqlite_master WHERE " + predicate);
  if (!Number.isInteger(Number(rows[0]?.total))) fail("Unable to inspect migration schema objects");
  return Number(rows[0].total);
}
async function verifyForwardObjects(version) {
  if (await countMigrationObjects(version) !== FORWARD_OBJECTS[version].length) {
    fail("Migration "+version+" ledger exists but required schema objects are missing");
  }
}

async function main() {
  if (!ACCOUNT_ID || !API_TOKEN) fail("Production Cloudflare credentials are required");
  verifyMigrationSourceChecksum("0012_branch_operations_metadata");
  verifyMigrationSourceChecksum("0013_company_governance_compliance");
  verifyMigrationSourceChecksum("0014_journal_branch_scope");
  verifyMigrationSourceChecksum("0015_reconciliation_null_provider_scope");
  verifyMigrationSourceChecksum("0016_customer_receipt_owners");
  verifyMigrationSourceChecksum("0017_operations_control_events");
  const config = readFileSync(CONFIG, "utf8");
  if (!config.includes('database_id = "' + DATABASE_ID + '"') ||
      !config.includes('migrations_dir = "backend/schema/migrations"')) {
    fail("Production Wrangler configuration does not identify the reviewed D1 database and migrations directory");
  }

  let rows = await query("SELECT version,checksum_sha256 FROM opoint_schema_migrations ORDER BY version");
  let count = validateMigrationLedger(rows);
  console.log("Verified " + count + " consecutive production migration records and their checksums.");

  if (count === 11) {
    const schemaPreflight = await query("SELECT " +
      "(SELECT COUNT(*) FROM pragma_table_info('branches') WHERE name IN ('town_council','location_label','public_phone','is_primary')) AS existing_columns," +
      "(SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN ('branches_one_active_primary_per_company','idx_branches_company_status_primary')) AS existing_indexes," +
      "(SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name='branch_primary_status_guard') AS existing_guards");
    if (!schemaPreflight[0] || Number(schemaPreflight[0].existing_columns) !== 0 ||
        Number(schemaPreflight[0].existing_indexes) !== 0 || Number(schemaPreflight[0].existing_guards) !== 0) {
      fail("Partial branch metadata exists without migration 0012 ledger evidence; refusing duplicate DDL");
    }
    const preflight = await query("SELECT COUNT(DISTINCT company_id) AS companies," +
      "SUM(CASE WHEN status='ACTIVE' THEN 1 ELSE 0 END) AS active_branches FROM branches");
    if (Number(preflight[0]?.companies) !== 1 || Number(preflight[0]?.active_branches) < 1) {
      fail("Production branch data does not match the single-company migration precondition");
    }
    console.log("Applying reviewed forward-only migration 0012.");
    executeMigration("0012_branch_operations_metadata");
    rows = await query("SELECT version,checksum_sha256 FROM opoint_schema_migrations ORDER BY version");
    count = validateMigrationLedger(rows);
    if (count !== 12) fail("Migration 0012 did not append the expected ledger record");
  }

  if (count === 12) {
    const partial = await query("SELECT " +
      "(SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN (" +
        "'governance_documents','company_legal_profiles','company_legal_profile_events'," +
        "'compliance_obligations','compliance_obligation_events','governance_document_events')) AS tables," +
      "(SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN (" +
        "'idx_governance_documents_company_type','idx_company_legal_profile_events_company'," +
        "'idx_compliance_obligations_due','idx_compliance_obligations_owner'," +
        "'idx_compliance_obligation_events_timeline','idx_governance_document_events_timeline'," +
        "'governance_document_event_type_once')) AS indexes," +
      "(SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name IN (" +
        "'company_legal_profile_events_no_update','company_legal_profile_events_no_delete'," +
        "'company_legal_profile_evidence_guard_insert','company_legal_profile_evidence_guard_update'," +
        "'governance_document_file_company_guard_insert','governance_document_file_company_guard_update'," +
        "'governance_document_independent_reviewer_guard','governance_document_verification_guard'," +
        "'governance_document_events_no_update','governance_document_events_no_delete'," +
        "'compliance_responsible_membership_guard_insert','compliance_responsible_membership_guard_update'," +
        "'compliance_obligation_events_no_update','compliance_obligation_events_no_delete'," +
        "'compliance_filed_obligation_guard_insert','compliance_filed_obligation_guard')) AS guards");
    if (!partial[0] || Number(partial[0].tables) !== 0 ||
        Number(partial[0].indexes) !== 0 || Number(partial[0].guards) !== 0) {
      fail("Partial governance schema exists without migration 0013 ledger evidence; refusing duplicate DDL");
    }
    console.log("Applying reviewed forward-only migration 0013.");
    executeMigration("0013_company_governance_compliance");
    rows = await query("SELECT version,checksum_sha256 FROM opoint_schema_migrations ORDER BY version");
    count = validateMigrationLedger(rows);
    if (count !== 13) fail("Migration 0013 did not append the expected ledger record");
  }

  if (count === 13) {
    const partial = await query("SELECT " +
      "(SELECT COUNT(*) FROM pragma_table_info('journal_entries') WHERE name='branch_id') AS columns," +
      "(SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='idx_journal_company_branch_created') AS indexes," +
      "(SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name IN ('journal_entry_branch_company_insert','journal_entry_branch_company_update','journal_entry_branch_delete_guard','journal_entry_branch_identity_update_guard')) AS guards");
    if (!partial[0] || Number(partial[0].columns) !== 0 ||
        Number(partial[0].indexes) !== 0 || Number(partial[0].guards) !== 0) {
      fail("Partial journal branch schema exists without migration 0014 ledger evidence; refusing duplicate DDL");
    }
    console.log("Applying reviewed forward-only migration 0014.");
    executeMigration("0014_journal_branch_scope");
    rows = await query("SELECT version,checksum_sha256 FROM opoint_schema_migrations ORDER BY version");
    count = validateMigrationLedger(rows);
    if (count !== 14) fail("Migration 0014 did not append the expected ledger record");
  }

  if (count === 14) {
    const duplicates = await query("SELECT COUNT(*) AS groups FROM (" +
      "SELECT company_id,branch_id,reconciliation_type,business_date FROM reconciliation_sessions " +
      "WHERE provider_code IS NULL GROUP BY company_id,branch_id,reconciliation_type,business_date HAVING COUNT(*) > 1)");
    if (!duplicates[0] || Number(duplicates[0].groups) !== 0) {
      fail("Duplicate provider-less reconciliation sessions exist; resolve them with an owner-approved audit before migration 0015");
    }
    const partial = await query("SELECT COUNT(*) AS indexes FROM sqlite_master WHERE type='index' AND name='idx_reconciliation_company_branch_type_date_without_provider'");
    if (!partial[0] || Number(partial[0].indexes) !== 0) {
      fail("Partial reconciliation uniqueness index exists without migration 0015 ledger evidence; refusing ambiguous schema");
    }
    console.log("Applying reviewed forward-only migration 0015.");
    executeMigration("0015_reconciliation_null_provider_scope");
    rows = await query("SELECT version,checksum_sha256 FROM opoint_schema_migrations ORDER BY version");
    count = validateMigrationLedger(rows);
    if (count !== 15) fail("Migration 0015 did not append the expected ledger record");
  }

  // Verify the baseline before applying any new schema to an existing 0015+ database.
  // An uninitialized empty company is a valid release state; actual onboarding is separate.
  if (count >= 15) {
    await verifyBranchMigration();
    await verifyGovernanceMigration();
    await verifyJournalBranchMigration();
    await verifyReconciliationNullProviderMigration();
  }

  if (count === 15) {
    const version = "0016_customer_receipt_owners";
    if (await countMigrationObjects(version) !== 0) fail("Partial customer receipt ownership schema without migration ledger");
    executeMigration(version);
    rows = await query("SELECT version,checksum_sha256 FROM opoint_schema_migrations ORDER BY version");
    count = validateMigrationLedger(rows);
    if (count !== 16) fail("Migration 0016 did not append the expected ledger record");
  }
  await verifyForwardObjects("0016_customer_receipt_owners");
  if (count === 16) {
    const version = "0017_operations_control_events";
    if (await countMigrationObjects(version) !== 0) fail("Partial operations controls schema without migration ledger");
    const duplicates = await query("SELECT COUNT(*) AS groups FROM (SELECT company_id,reference_id,movement_type FROM stock_movements WHERE reference_type='STOCK_TRANSFER' AND reference_id IS NOT NULL GROUP BY company_id,reference_id,movement_type HAVING COUNT(*) > 1)");
    if (!duplicates[0] || Number(duplicates[0].groups) !== 0) fail("Duplicate stock transfer movements require manual reconciliation");
    executeMigration(version);
    rows = await query("SELECT version,checksum_sha256 FROM opoint_schema_migrations ORDER BY version");
    count = validateMigrationLedger(rows);
    if (count !== 17) fail("Migration 0017 did not append the expected ledger record");
  }
  await verifyForwardObjects("0017_operations_control_events");
  if (count !== EXPECTED_MIGRATIONS.length) fail("Production migration sequence is incomplete");
  await verifyBranchMigration();
  await verifyGovernanceMigration();
  await verifyJournalBranchMigration();
  await verifyReconciliationNullProviderMigration();
  console.log("Production Opoint D1 now has the reviewed 0012–0017 schemas and guards. No application records were seeded.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    process.stderr.write("Opoint production D1 migration stopped: " +
      (error instanceof Error ? error.message : "unknown error") + "\n");
    process.exitCode = 1;
  });
}
