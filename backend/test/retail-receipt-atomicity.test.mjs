import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handleRetailWriteRoutes } from "../src/retail-operations.mjs";

function isolatedDatabase() {
  const sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON");
  sql.exec(readFileSync(new URL("../schema/bootstrap.sql", import.meta.url), "utf8"));
  const migrations = new URL("../schema/migrations/", import.meta.url);
  for (const file of readdirSync(migrations).filter(f => f.endsWith(".sql")).sort()) {
    sql.exec(readFileSync(new URL(file, migrations), "utf8"));
  }
  sql.exec(`
    INSERT INTO companies(id,slug,display_name) VALUES ('co','otya','Otya');
    INSERT INTO branches(id,company_id,branch_code,name) VALUES ('br','co','MAIN','Main');
    INSERT INTO ledger_accounts(id,company_id,account_code,name,account_type,normal_balance)
      VALUES ('cash','co','1000','Drawer','ASSET','DEBIT'),
        ('inventory','co','1200','Inventory','ASSET','DEBIT'),
        ('revenue','co','4000','Revenue','INCOME','CREDIT'),
        ('cost','co','5000','Cost','EXPENSE','DEBIT');
    INSERT INTO cash_accounts(id,company_id,branch_id,ledger_account_id,account_type,account_code,display_name,work_area)
      VALUES ('drawer','co','br','cash','CASH_DRAWER','D1','Retail drawer','RETAIL');
    INSERT INTO cash_sessions(id,company_id,branch_id,cash_account_id,opened_by,opening_amount,expected_closing_amount,status)
      VALUES ('session','co','br','drawer','staff',10000,10000,'OPEN');
    INSERT INTO inventory_locations(id,company_id,branch_id,code,name) VALUES ('loc','co','br','MAIN','Shop stock');
    INSERT INTO products(id,company_id,sku,name,cost_amount,selling_amount)
      VALUES ('p','co','TEST-001','Synthetic product',250,1000);
    INSERT INTO stock_movements(id,company_id,product_id,location_id,movement_type,quantity_delta,quantity_after,unit_cost_amount,reference_type,reference_id,idempotency_key,actor_id,reason)
      VALUES ('stock','co','p','loc','OPENING',10,10,250,'OPENING_STOCK','stock','seed-stock','staff','Synthetic stock');
  `);
  const DB = {
    prepare(query) {
      return {
        bind(...params) {
          const statement = sql.prepare(query);
          const bound = Object.fromEntries(params.map((value, i) => [String(i + 1), value]));
          return {
            async first() { return statement.get(bound) ?? null; },
            async all() { return { results: statement.all(bound) }; },
            run() { return statement.run(bound); },
          };
        },
      };
    },
    async batch(statements) {
      sql.exec("BEGIN");
      try {
        const results = statements.map(statement => statement.run());
        sql.exec("COMMIT");
        return results;
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return { sql, DB };
}
const identity = { userId: "staff" };
const membership = { role_key: "OWNER" };
const context = {
  companyId: "co", scopedBranchId: "br", privileged: true, requestId: "synthetic-test",
  async requireArea() { return {}; },
};
function saleRequest(quantity = 2) {
  return new Request("https://atlas.invalid/v1/sales", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "synthetic-sale-idempotency" },
    body: JSON.stringify({ paymentMethod: "CASH", cashSessionId: "session",
      items: [{ productId: "p", quantity, unitPriceAmount: 1 }],
      totalAmount: 1, receiptNumber: "client-forgery", user_id: "untrusted-customer" }),
  });
}
const count = (sql, table) => sql.prepare("SELECT count(*) AS n FROM " + table).get().n;

test("completed cash sale issues one immutable receipt with server-priced lines and no claim code", async () => {
  const { sql, DB } = isolatedDatabase();
  try {
    const response = await handleRetailWriteRoutes(saleRequest(), { DB }, identity, membership, context);
    const body = await response.json();
    assert.equal(response.status, 201, JSON.stringify(body));
    const receipt = sql.prepare("SELECT * FROM issued_receipts").get();
    assert.equal(receipt.id, body.data.issuedReceiptId);
    assert.equal(receipt.source_id, body.data.id);
    assert.equal(receipt.receipt_number, body.data.receiptNumber);
    assert.equal(receipt.total_amount, 2000);
    assert.equal(receipt.issue_status, "ISSUED");
    assert.equal(receipt.customer_display_name, null);
    assert.equal(receipt.customer_contact_last4, null);
    const snapshot = JSON.parse(receipt.receipt_snapshot_json);
    assert.deepEqual(snapshot, {
      version: 1, receiptNumber: body.data.receiptNumber, currency: "UGX", paymentMethod: "CASH",
      subtotalAmount: 2000, discountAmount: 0, taxAmount: 0, totalAmount: 2000,
      lines: [{ name: "Synthetic product", quantity: 2, unitPriceAmount: 1000,
        discountAmount: 0, lineTotalAmount: 2000 }],
    });
    assert.match(receipt.verification_token_hash, /^[a-f0-9]{64}$/);
    assert.ok(!JSON.stringify(body).includes(receipt.verification_token_hash));
    assert.equal(Object.hasOwn(body.data, "costAmount"), false);
    assert.equal(sql.prepare("SELECT event_type FROM receipt_events").get().event_type, "ISSUED");
    assert.equal(sql.prepare("SELECT status FROM journal_entries").get().status, "POSTED");
    assert.equal(sql.prepare("SELECT expected_closing_amount FROM cash_sessions").get().expected_closing_amount, 12000);
    assert.equal(sql.prepare("SELECT sum(quantity_delta) AS n FROM stock_movements").get().n, 8);
    assert.throws(() => sql.prepare("UPDATE issued_receipts SET total_amount=1").run(), /RECEIPT_IMMUTABLE/);
    assert.throws(() => sql.prepare("DELETE FROM issued_receipts").run(), /RECEIPTS_ARE_RETAINED/);
    // Changing catalogue price cannot affect historical receipt.
    sql.exec("UPDATE products SET selling_amount=5000");
    const retry = await handleRetailWriteRoutes(saleRequest(), { DB }, identity, membership, context);
    const replay = await retry.json();
    assert.equal(retry.status, 201);
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.data.issuedReceiptId, receipt.id);
    assert.equal(Object.hasOwn(replay.data, "costAmount"), false);
    assert.equal(count(sql, "sales"), 1);
    assert.equal(count(sql, "issued_receipts"), 1);
    assert.equal(count(sql, "receipt_events"), 1);
    const conflict = await handleRetailWriteRoutes(saleRequest(3), { DB }, identity, membership, context);
    assert.equal(conflict.status, 409);
    assert.equal(count(sql, "sales"), 1);
    assert.equal(sql.prepare("PRAGMA foreign_key_check").all().length, 0);
  } finally { sql.close(); }
});

test("receipt failure rolls back the entire sale and permits a safe retry", async () => {
  const { sql, DB } = isolatedDatabase();
  try {
    sql.exec("CREATE TRIGGER simulated_receipt_failure BEFORE INSERT ON issued_receipts BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END");
    const failed = await handleRetailWriteRoutes(saleRequest(), { DB }, identity, membership, context);
    assert.equal(failed.status, 500);
    for (const table of ["sales", "sale_lines", "sale_payments", "payment_intents", "journal_entries",
      "journal_lines", "issued_receipts", "receipt_events", "idempotency_records", "audit_events"]) {
      assert.equal(count(sql, table), 0, table);
    }
    assert.equal(count(sql, "stock_movements"), 1);
    assert.equal(sql.prepare("SELECT expected_closing_amount FROM cash_sessions").get().expected_closing_amount, 10000);
    sql.exec("DROP TRIGGER simulated_receipt_failure");
    assert.equal((await handleRetailWriteRoutes(saleRequest(), { DB }, identity, membership, context)).status, 201);
    assert.equal(count(sql, "issued_receipts"), 1);
  } finally { sql.close(); }
});
