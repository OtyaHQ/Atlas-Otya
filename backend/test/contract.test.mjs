import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker, { isUGXAmount, normalizeCompanyName, normalizeSlug, maskPhone, maskEmail, parseProductInput, REQUIRED_TABLES, REQUIRED_GUARDS, REQUIRED_INDEXES } from "../src/index.mjs";

test("company name and slug normalization are bounded and stable", () => {
  assert.equal(normalizeCompanyName("  Otya   Retail  "), "Otya Retail");
  assert.equal(normalizeSlug("Mbirizi Electronics & Phones"), "mbirizi-electronics-phones");
  assert.match(normalizeSlug(""), /^[a-z0-9-]+$/);
});

test("money validation accepts integer UGX only", () => {
  assert.equal(isUGXAmount(125000), true);
  assert.equal(isUGXAmount(0), true);
  assert.equal(isUGXAmount(12.5), false);
  assert.equal(isUGXAmount(-1), false);
  assert.equal(isUGXAmount(Number.MAX_SAFE_INTEGER), false);
});

test("product input rejects floats and malformed SKU", () => {
  assert.equal(parseProductInput({ sku: "PHONE-01", name: "Android phone", costAmount: 1000, sellingAmount: 1500 }).value.sellingAmount, 1500);
  assert.equal(parseProductInput({ sku: "P", name: "Phone", sellingAmount: 1000 }).error, "invalid_sku");
  assert.equal(parseProductInput({ sku: "PHONE-02", name: "Phone", costAmount: 100.5, sellingAmount: 200 }).error, "amounts_must_be_whole_ugx");
});

test("Opoint readiness contract includes ledger guards and required product tables", () => {
  assert.ok(REQUIRED_TABLES.includes("companies"));
  assert.ok(REQUIRED_TABLES.includes("payment_intents"));
  assert.ok(REQUIRED_GUARDS.includes("trg_journal_post_balance_guard"));
  assert.ok(REQUIRED_GUARDS.includes("journal_entry_branch_company_insert"));
  assert.ok(REQUIRED_GUARDS.includes("journal_entry_branch_company_update"));
  assert.ok(REQUIRED_GUARDS.includes("journal_entry_branch_delete_guard"));
  assert.ok(REQUIRED_GUARDS.includes("journal_entry_branch_identity_update_guard"));
  assert.ok(REQUIRED_INDEXES.includes("idx_reconciliation_company_branch_type_date_without_provider"));
});

test("protected endpoints reject missing bearer tokens before data access", async () => {
  let touched = false;
  const env = {
    DB: { prepare() { touched = true; throw new Error("database should not be queried"); } },
  };
  const response = await worker.fetch(new Request("https://opoint-staging.invalid/v1/me"), env);
  assert.equal(response.status, 401);
  assert.equal(touched, false);
});

test("customer PII masking preserves only safe contact hints", () => {
  assert.equal(maskPhone("+256 700 123456"), "••••••3456");
  assert.equal(maskEmail("peter@example.com"), "p***@example.com");
  assert.equal(maskPhone(null), null);
  assert.equal(maskEmail("invalid"), null);
});

test("readiness checks include the operational tables exposed by the API", () => {
  for (const table of ["customers", "suppliers", "stock_movements", "cash_sessions", "purchase_orders", "business_expenses", "reconciliation_sessions", "agency_operations"]) {
    assert.ok(REQUIRED_TABLES.includes(table), table);
  }
});

test("production Worker manifest keeps Cloudflare Issues enabled across deploys", () => {
  const config = readFileSync(new URL("../../wrangler.toml", import.meta.url), "utf8");
  assert.ok(config.includes("[observability.issues]\nenabled = true"));
});

test("company bootstrap requires the configured OID founder identity and an idempotency fingerprint", () => {
  const source = readFileSync(new URL("../src/index.mjs", import.meta.url), "utf8");
  const block = source.slice(source.indexOf("async function createCompany"), source.indexOf("function normalizeBranchInput", source.indexOf("async function createCompany")));
  assert.match(block, /identity\.emailVerified !== true/);
  assert.match(block, /verified_account_email_required/);
  const guard = source.slice(source.indexOf("async function isAuthorizedBootstrapOwner"), source.indexOf("async function createCompany"));
  assert.match(guard, /identity\.emailVerified !== true/);
  assert.match(guard, /resolveOpointSecret\(env\.OTYAPOINT_BOOTSTRAP_OWNER_ID\)/);
  assert.match(guard, /authorizedOwnerSubject && identity\.userId === authorizedOwnerSubject/);
  assert.match(block, /!await isAuthorizedBootstrapOwner\(env, identity\)/);
  assert.match(block, /owner_bootstrap_not_authorized/);
  assert.match(block, /JSON\.stringify\(\{ displayName, legalName, branchName, ownerName \}\)/);
  assert.match(block, /idempotency_key_reused_with_different_request/);
});

test("physical SIM transactions and biller directory remain unavailable even if execution flags are enabled", async () => {
  let touched = false;
  const env = {
    PAYMENT_EXECUTION_ENABLED: "true", PROVIDER_EXECUTION_ENABLED: "true",
    DB: { prepare() { touched = true; throw new Error("unexpected database access"); } },
    OID: { fetch() { touched = true; throw new Error("unexpected upstream request"); } },
  };
  for (const [method, path] of [
    ["GET", "/v1/billers"], ["GET", "/v1/billers/anything"],
    ["POST", "/v1/billers"], ["POST", "/v1/agency/operations"],
    ["POST", "/v1/agency/deposits"], ["POST", "/v1/agency/withdrawals"],
    ["POST", "/v1/agency/bills"], ["PATCH", "/v1/agency/operations/old"],
    ["POST", "/v1/payment-intents"], ["POST", "/v1/payment-intents/old/execute"],
    ["DELETE", "/v1/payment-intents/old"],
  ]) {
    const response = await worker.fetch(new Request("https://opoint.invalid" + path,
      { method, headers: { authorization: "Bearer synthetic-token" } }), env);
    assert.equal(response.status, 404, method + " " + path);
  }
  // Existing audit reads remain authenticated, rather than being public.
  for (const path of ["/v1/agency/operations", "/v1/payment-intents"]) {
    assert.equal((await worker.fetch(new Request("https://opoint.invalid" + path), env)).status, 401);
  }
  const response = await worker.fetch(new Request("https://opoint.invalid/v1/capabilities"), env);
  const caps = await response.json();
  for (const flag of ["providerExecutionEnabled", "paymentsEnabled", "agencyOperationsEnabled", "billPaymentsEnabled", "airtimeAndDataEnabled"]) {
    assert.equal(caps[flag], false, flag);
  }
  assert.equal(caps.salesPostingEnabled, true);
  assert.equal(touched, false);
});
