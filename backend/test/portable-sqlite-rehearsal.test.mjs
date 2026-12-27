import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, chmodSync, readFileSync, writeFileSync, existsSync, linkSync, unlinkSync, rmdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import worker from "../src/index.mjs";
import { openRehearsalDatabase } from "../portable/sqlite-d1.mjs";
import { createReadOnlyAtlasHost, createBranchManagementAtlasHost, oidVerificationBinding } from "../portable/http-host.mjs";
import { bootstrapRehearsal } from "../portable/bootstrap.mjs";
import { runAtlasRecovery } from "../portable/recovery-cli.mjs";
import { publishAtlasBackup, verifyAtlasCopies, restoreAtlasBackup, createAtlasArchive } from "../portable/cold-archive.mjs";

test("adapter binds numbered parameters, enforces FK and atomically rolls back invalid batches", async () => {
  const db = openRehearsalDatabase();
  const other = openRehearsalDatabase();
  try {
    db.sqlite.exec("CREATE TABLE parent(id INTEGER PRIMARY KEY); CREATE TABLE child(id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id));");
    const stmt = db.DB.prepare("SELECT ?2 AS b, ?1 AS a, ?1 AS c");
    assert.deepEqual(await stmt.bind(9, 8).first(), { b: 8, a: 9, c: 9 });
    assert.equal(await stmt.bind(1, 2).first("a"), 1);
    await assert.rejects(db.DB.batch([other.DB.prepare("SELECT 1")]), /different database/);
    await assert.rejects(db.DB.batch([
      db.DB.prepare("INSERT INTO parent VALUES (?1)").bind(1),
      db.DB.prepare("INSERT INTO child VALUES (?1, ?2)").bind(1, 99),
    ]), /FOREIGN KEY/);
    assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM parent").first("n"), 0);
    const result = await db.DB.batch([
      db.DB.prepare("INSERT INTO parent VALUES (?1)").bind(1),
      db.DB.prepare("INSERT INTO child VALUES (?1, ?2)").bind(1, 1),
      db.DB.prepare("SELECT * FROM child"),
    ]);
    assert.equal(result[0].meta.changes, 1);
    assert.deepEqual(result[2].results, [{ id: 1, parent_id: 1 }]);
  } finally { db.close(); other.close(); }
});

test("real backend boots all canonical migrations, enforces authentication, and persists approved synthetic company setup across restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "opoint-portable-"));
  const file = join(dir, "rehearsal.sqlite");
  let db = openRehearsalDatabase(file);
  try {
    bootstrapRehearsal(db.sqlite);
    assert.throws(() => bootstrapRehearsal(db.sqlite), /empty/);
    // In-process fixture only; no listening HTTP service, network call or real identity.
    let receiptRoutingCalls = 0;
    const fakeReceiptToken = 'synthetic-only-receipt-service-secret-123456789';
    const OID = { async fetch(req) {
      assert.equal(new URL(req.url).hostname, "oid");
      const token = req.headers.get("authorization");
      const path = new URL(req.url).pathname;
      if (path === '/internal/atlas/receipt-recipient') {
        receiptRoutingCalls++;
        assert.equal(req.method,'POST');
        assert.equal(token,'Bearer synthetic-owner');
        assert.equal(req.headers.get('x-otya-service'),'atlas-receipts');
        assert.equal(req.headers.get('x-otya-service-token'),fakeReceiptToken);
        const payload = await req.json();
        assert.equal(payload.phone_number,'+256700000000');
        assert.equal(typeof payload.branch_id,'string');
        return Response.json({ok:true,recipient_subject:'synthetic-receipt-account'});
      }
      if (path === '/auth/client/onboarding/status') return Response.json({ok:true,user_id:token.slice(7),ready:true,email_verified:true,phone_verified:true});
      assert.equal(path, "/auth/verify");
      if (!["Bearer synthetic-owner", "Bearer synthetic-other", "Bearer synthetic-receipt-account"].includes(token)) return new Response(null, { status: 401 });
      return Response.json({ ok: true, user_id: token.slice(7), email: token.slice(7) + "@local.invalid", email_verified: true });
    } };
    const env = { DB: db.DB, OID, OTYAPOINT_BOOTSTRAP_OWNER_ID: "synthetic-owner", PAYMENT_EXECUTION_ENABLED: "false",
      PROVIDER_EXECUTION_ENABLED: "false", PHONE_VERIFICATION_ENABLED: "false", ACCOUNT_EVENT_EMAIL_ENABLED: "false" };
    const call = (path, { token = "synthetic-owner", method = "GET", body, headers = {} } = {}) =>
      worker.fetch(new Request("https://opoint.invalid" + path, { method, headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...headers, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }), env);
    const health = await call("/health", { token: null });
    assert.equal(health.status, 200, await health.clone().text());
    assert.equal((await health.json()).schemaReady, true);
    assert.equal((await call("/v1/me", { token: null })).status, 401);
    const caps = await (await call("/v1/capabilities")).json();
    assert.equal(caps.paymentsEnabled, false);
    assert.equal(caps.providerExecutionEnabled, false);
    assert.equal(caps.automaticCustomerReceiptsEnabled,false);
    assert.equal((await call('/v1/client/receipts',{token:'synthetic-receipt-account'})).status,503);
    const options = { method: "POST", body: { displayName: "Synthetic Company", branchName: "Main", ownerName: "Owner" }, headers: { "idempotency-key": "portable-test-001" } };
    assert.equal((await call("/v1/companies", { ...options, token: "synthetic-other" })).status, 403);
    const created = await call("/v1/companies", options);
    assert.equal(created.status, 201, await created.clone().text());
    const data = (await created.json()).data;
    assert.ok(data.company.id);
    assert.equal(data.company.status, "SETUP");
    const replay = await call("/v1/companies", options);
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).idempotentReplay, true);
    assert.equal((await call("/v1/companies", { ...options, body: { ...options.body, displayName: "Different" } })).status, 409);
    const headers = { "x-company-id": data.company.id };
    assert.equal((await call("/v1/branches", { token: "synthetic-other", headers })).status, 403);
    assert.equal((await call("/v1/products", { method: "POST", headers, body: { sku: "TEST-01", name: "Synthetic item" } })).status, 423);
    db.close();
    db = openRehearsalDatabase(file);
    env.DB = db.DB;
    const me = await call("/v1/me");
    assert.equal(me.status, 200);
    assert.equal((await me.json()).data.memberships[0].company_id, data.company.id);
    const branches = await call("/v1/branches", { headers });
    assert.equal(branches.status, 200, await branches.clone().text());
    assert.equal((await branches.json()).data.length, 1);
    assert.equal((await db.DB.prepare("SELECT count(*) AS n FROM ledger_accounts").first()).n, 9);
    // Synthetic fixture only: model an already-approved active company for
    // retail parity; the real governance activation flow is not bypassed in production.
    db.sqlite.prepare("UPDATE companies SET status='ACTIVE' WHERE id=?").run(data.company.id);
    const retailHeaders = { ...headers, "x-branch-id": data.branch.id };
    const post = (path, body, key) => call(path, { method: "POST", body, headers: { ...retailHeaders, "idempotency-key": key } });
    const productResponse = await post("/v1/products", { sku: "TEST-01", name: "Synthetic item", costAmount: 1000, sellingAmount: 1500 }, "portable-product-01");
    assert.equal(productResponse.status, 201, await productResponse.clone().text());
    const product = (await productResponse.json()).data;
    const stockResponse = await post("/v1/stock/opening", { productId: product.id, quantity: 5, reason: "Synthetic opening stock" }, "portable-stock-001");
    assert.equal(stockResponse.status, 201, await stockResponse.clone().text());
    const drawer = await db.DB.prepare("SELECT id FROM cash_accounts WHERE company_id=?1").bind(data.company.id).first();
    const sessionResponse = await post("/v1/cash/sessions", { cashAccountId: drawer.id, openingAmount: 0 }, "portable-session-01");
    assert.equal(sessionResponse.status, 201, await sessionResponse.clone().text());
    const session = (await sessionResponse.json()).data;
    db.sqlite.prepare("INSERT INTO customers(id,company_id,customer_ref,display_name,email) VALUES (?,?,?,?,?)").run("synthetic-customer",data.company.id,"SAMPLE","Original Customer","private@example.invalid");
    // Both gates are enabled only in this in-process synthetic test.
    env.CLIENT_AUTOMATIC_RECEIPTS_ENABLED='true';
    env.CLIENT_RECEIPT_HISTORY_ENABLED='true';
    env.CLIENT_RECEIPT_SERVICE_TOKEN=fakeReceiptToken;
    const saleBody = { paymentMethod: "CASH", cashSessionId: session.id, items: [{ productId: product.id, quantity: 2 }],customerId:"synthetic-customer",tenderedAmount:5000,customerPhone:'0700000000',customerReceiptRequested:true };
    assert.equal((await post('/v1/sales',{...saleBody,customerReceiptRequested:false},'synthetic-consent-missing')).status,400);
    assert.equal((await post('/v1/sales',{...saleBody,recipientSubject:'synthetic-other'},'synthetic-receipt-forged')).status,400);
    assert.equal((await post("/v1/sales",{...saleBody,tenderedAmount:2000},"portable-insufficient-tender")).status,409);
    assert.equal(receiptRoutingCalls,0);
    // Receipt issuance failure must roll back the whole sale, not leave a paid
    // order, consumed stock or cash ledger without a receipt.
    db.sqlite.exec("CREATE TRIGGER synthetic_reject_receipt BEFORE INSERT ON issued_receipts BEGIN SELECT RAISE(ABORT,'synthetic receipt failure'); END");
    assert.equal((await post("/v1/sales",saleBody,"portable-receipt-failure")).status,500);
    assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM sales").first("n"),0);
    assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM issued_receipts").first("n"),0);
    assert.equal(await db.DB.prepare("SELECT sum(quantity_delta) AS n FROM stock_movements").first("n"),5);
    assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM payment_intents").first("n"),0);
    db.sqlite.exec("DROP TRIGGER synthetic_reject_receipt");
    db.sqlite.exec("CREATE TRIGGER synthetic_reject_owner BEFORE INSERT ON customer_receipt_owners BEGIN SELECT RAISE(ABORT,'synthetic owner failure'); END");
    assert.equal((await post('/v1/sales',saleBody,'portable-owner-failure')).status,500);
    assert.equal(await db.DB.prepare('SELECT count(*) AS n FROM sales').first('n'),0);
    assert.equal(await db.DB.prepare('SELECT count(*) AS n FROM issued_receipts').first('n'),0);
    assert.equal(await db.DB.prepare('SELECT sum(quantity_delta) AS n FROM stock_movements').first('n'),5);
    db.sqlite.exec('DROP TRIGGER synthetic_reject_owner');
    const saleResponse = await post("/v1/sales", saleBody, "portable-sale-001");
    assert.equal(saleResponse.status, 201, await saleResponse.clone().text());
    const postedSale = (await saleResponse.json()).data;
    assert.equal(Object.hasOwn(postedSale,'recipientSubject'),false);
    assert.equal(await db.DB.prepare('SELECT identity_subject FROM customer_receipt_owners').first('identity_subject'),'synthetic-receipt-account');
    assert.throws(()=>db.sqlite.exec("UPDATE customer_receipt_owners SET identity_subject='synthetic-other'"),/RECEIPT_OWNER_IMMUTABLE/);
    assert.throws(()=>db.sqlite.exec('DELETE FROM customer_receipt_owners'),/RECEIPT_OWNER_RETAINED/);
    const owned = await call('/v1/client/receipts',{token:'synthetic-receipt-account'});
    assert.equal(owned.status,200,await owned.clone().text());
    assert.match(owned.headers.get('cache-control'),/no-store/);
    assert.deepEqual((await owned.json()).receipts.map(r=>r.receiptNumber),[postedSale.receiptNumber]);
    assert.deepEqual((await (await call('/v1/client/receipts',{token:'synthetic-other'})).json()).receipts,[]);
    assert.deepEqual((await (await call('/v1/client/receipts',{token:'synthetic-owner'})).json()).receipts,[]);
    assert.equal((await call('/v1/client/receipts?identity_subject=synthetic-receipt-account',{token:'synthetic-other'})).status,400);
    assert.equal((await call('/v1/client/receipts',{token:null})).status,401);
    const routingState=await db.DB.prepare("SELECT request_fingerprint,response_body_json FROM idempotency_records WHERE operation_scope='RETAIL_CASH_SALE'").first();
    assert.equal(JSON.stringify(routingState).includes('0700000000'),false);
    assert.equal(JSON.stringify(routingState).includes('synthetic-receipt-account'),false);
    const lookupPath = "/v1/retail/purchase-lookup?receipt=" + encodeURIComponent(postedSale.receiptNumber);
    const purchaseResponse = await call(lookupPath, { headers: retailHeaders });
    assert.equal(purchaseResponse.status, 200, await purchaseResponse.clone().text());
    const purchase = (await purchaseResponse.json()).data;
    assert.equal(purchase.paymentState, "CASH_RECORDED");
    assert.equal(purchase.customerLinked, true);
    assert.equal(purchase.receiptDetails.customerName,"Original Customer");
    assert.equal(purchase.receiptDetails.staffName,"Owner");
    assert.equal(purchase.receiptDetails.tenderedAmount,5000);
    assert.equal(purchase.receiptDetails.changeAmount,2000);
    assert.equal(purchase.receiptDetails.sellerName,null);
    assert.equal(JSON.stringify(purchase).includes("private@example.invalid"),false);
    db.sqlite.prepare("UPDATE customers SET display_name=? WHERE id=?").run("Updated Customer","synthetic-customer");
    db.sqlite.prepare("UPDATE staff_memberships SET display_name=? WHERE company_id=?").run("Updated Staff",data.company.id);
    const historical=(await (await call(lookupPath,{headers:retailHeaders})).json()).data;
    assert.equal(historical.receiptDetails.customerName,"Original Customer");
    assert.equal(historical.receiptDetails.staffName,"Owner");
    assert.equal(purchase.totalAmount, 3000);
    assert.deepEqual(purchase.items, [{sku:"TEST-01",name:"Synthetic item",quantity:2,unitPrice:1500,total:3000}]);
    assert.equal(purchase.receiptStatus, "ISSUED");
    assert.equal(purchase.cashReceiptPrintable, true);
    assert.equal(purchase.subtotalAmount,3000);
    assert.equal(postedSale.receiptStatus, "ISSUED");
    assert.equal(JSON.stringify(purchase).includes("cost"), false);
    assert.equal((await call(lookupPath, {headers})).status, 400);
    assert.equal((await call(lookupPath, {headers:retailHeaders,token:"synthetic-other"})).status, 403);
    assert.equal((await call(lookupPath, {headers:{...headers,"x-branch-id":"unknown-branch"}})).status, 403);
    assert.equal((await call("/v1/retail/purchase-lookup?receipt=NOT-FOUND", {headers:retailHeaders})).status, 404);
    assert.equal((await call(lookupPath+"&receipt=OTHER", {headers:retailHeaders})).status, 400);
    const callsBeforeReplay=receiptRoutingCalls;
    const saleReplay = await post("/v1/sales", {...saleBody,customerPhone:'+256700000000'}, "portable-sale-001");
    assert.ok([200, 201].includes(saleReplay.status), await saleReplay.clone().text());
    assert.equal((await saleReplay.json()).idempotentReplay, true);
    assert.equal(receiptRoutingCalls,callsBeforeReplay);
    assert.equal((await post('/v1/sales',{...saleBody,customerPhone:'0700000001'},'portable-sale-001')).status,409);
    assert.equal(receiptRoutingCalls,callsBeforeReplay);
    // An overlong key cannot truncate into a legitimate idempotency key.
    assert.equal((await post("/v1/sales",saleBody,"x".repeat(81))).status,400);
    // Another authorized cashier may work at this branch but cannot replay
    // another operator's cash sale with a copied request/key.
    db.sqlite.exec("SAVEPOINT synthetic_replay_scope");
    try {
      db.sqlite.prepare("INSERT INTO staff_memberships(id,company_id,branch_id,identity_subject,display_name,role_key,status) VALUES (?,?,?,?,?,'CASHIER','ACTIVE')").run("synthetic-replay-cashier",data.company.id,data.branch.id,"synthetic-other","Other Cashier");
      db.sqlite.prepare("INSERT INTO staff_work_assignments(id,company_id,staff_membership_id,branch_id,work_area,duty_role,status,idempotency_key,request_fingerprint,reason,created_by) VALUES (?,?,?,?,'RETAIL','OPERATOR','ACTIVE',?,?,?,?)").run("synthetic-replay-assignment",data.company.id,"synthetic-replay-cashier",data.branch.id,"synthetic-replay-assignment","test-fingerprint","Synthetic replay scope test","synthetic-owner");
      const denied=await call("/v1/sales",{token:"synthetic-other",method:"POST",body:saleBody,headers:{...retailHeaders,"idempotency-key":"portable-sale-001"}});
      assert.equal(denied.status,403,await denied.clone().text());
      assert.equal((await denied.json()).error,"cash_session_operator_mismatch");
    } finally { db.sqlite.exec("ROLLBACK TO synthetic_replay_scope; RELEASE synthetic_replay_scope"); }

    assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM sales").first("n"), 1);
    assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM issued_receipts").first("n"), 1);
    assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM receipt_events WHERE event_type='ISSUED'").first("n"), 1);
    const receiptRecord = await db.DB.prepare("SELECT receipt_snapshot_json FROM issued_receipts").first();
    assert.equal(JSON.parse(receiptRecord.receipt_snapshot_json).receiptNumber,postedSale.receiptNumber);
    assert.equal(receiptRecord.receipt_snapshot_json.includes("cost"),false);
    assert.throws(()=>db.sqlite.exec("UPDATE issued_receipts SET receipt_snapshot_json='{}'"),/RECEIPT_IMMUTABLE/);
    assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM receipt_events WHERE event_type='ISSUED'").first("n"),1);
    assert.equal(await db.DB.prepare("SELECT sum(quantity_delta) AS n FROM stock_movements").first("n"), 3);
    assert.equal(await db.DB.prepare("SELECT expected_closing_amount AS n FROM cash_sessions WHERE id=?1").bind(session.id).first("n"), 3000);
    const journals = await db.DB.prepare("SELECT e.id,e.status,SUM(l.debit_amount) AS debit,SUM(l.credit_amount) AS credit FROM journal_entries e JOIN journal_lines l ON e.id=l.journal_entry_id GROUP BY e.id").all();
    assert.equal(journals.results.length, 2);
    assert.ok(journals.results.every(row => row.status === "POSTED" && row.debit === row.credit && row.debit > 0));
    // In a synthetic rollback-only transaction, simulate a drawer mapping that
    // no longer agrees with the original posted journal. The sale and payment
    // still exist but the lookup must fail closed.
    db.sqlite.exec("BEGIN");
    try {
      db.sqlite.exec("UPDATE cash_accounts SET ledger_account_id=(SELECT id FROM ledger_accounts WHERE account_code='4000' AND ledger_accounts.company_id=cash_accounts.company_id) WHERE account_type='CASH_DRAWER' AND work_area='RETAIL'");
      const mismatch=(await (await call(lookupPath,{headers:retailHeaders})).json()).data;
      assert.equal(mismatch.paymentState,"RECORD_REVIEW");
      assert.equal(mismatch.cashReceiptPrintable,false);
    } finally { db.sqlite.exec("ROLLBACK"); }
    assert.equal((await (await call(lookupPath,{headers:retailHeaders})).json()).data.cashReceiptPrintable,true);
    // Independently rehearse serialized sale and partial collection in a
    // disposable copy so real batch transactions still commit.
    const baseDb=db;
    const serialFile=join(dir,"serial-rehearsal.sqlite");
    db.sqlite.prepare("VACUUM INTO ?").run(serialFile);
    db=openRehearsalDatabase(serialFile);env.DB=db.DB;
    try {
      const source=db.sqlite.prepare("SELECT id FROM inventory_locations WHERE branch_id=?").get(data.branch.id).id;
      db.sqlite.prepare("INSERT INTO branches(id,company_id,branch_code,name,status,is_primary) VALUES (?,?,?,?,?,0)").run("destination-branch",data.company.id,"DEST","Destination","ACTIVE");
      db.sqlite.prepare("INSERT INTO inventory_locations(id,company_id,branch_id,code,name,status) VALUES (?,?,?,?,?,'ACTIVE')").run("destination-stock",data.company.id,"destination-branch","BR-DEST-MAIN","Destination stock");
      const transfer={sourceLocationId:source,destinationLocationId:"destination-stock",productId:product.id,quantity:1,reason:"Synthetic confirmed transfer",confirmPhysicalTransfer:true};
      assert.equal((await post("/v1/retail/transfers",{...transfer,quantity:4},"over-transfer")).status,409);
      assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM retail_stock_transfers").first("n"),0);
      const transferResponse=await post("/v1/retail/transfers",transfer,"transfer-001");
      assert.equal(transferResponse.status,201,await transferResponse.clone().text());
      assert.equal((await (await post("/v1/retail/transfers",transfer,"transfer-001")).json()).idempotentReplay,true);
      assert.equal(await db.DB.prepare("SELECT sum(quantity_delta) AS n FROM stock_movements").first("n"),3);
      assert.equal(await db.DB.prepare("SELECT sum(quantity_delta) AS n FROM stock_movements WHERE location_id='destination-stock'").first("n"),1);
      const destinationQuote=await call("/v1/retail/collection-quote",{method:"POST",body:{items:[{productId:product.id,quantity:1}]},headers:{...retailHeaders,"x-branch-id":"destination-branch"}});
      assert.equal(destinationQuote.status,200,await destinationQuote.clone().text());
      const stockOptions=await call("/v1/retail/stock-options",{headers:retailHeaders});
      assert.equal(stockOptions.status,200);
      assert.ok((await stockOptions.json()).data.some(x=>x.location_id==="destination-stock"&&x.quantity_on_hand===1&&x.serial_registration_allowed===1));
      assert.throws(()=>db.sqlite.exec("DELETE FROM stock_movements WHERE reference_type='RETAIL_TRANSFER'"),/TRANSFER_MOVEMENTS_APPEND_ONLY/);
      const ordinaryReturn=(quantity)=>({receipt:postedSale.receiptNumber,confirmPhysicalReturn:true,reason:"DEFECTIVE",items:[{sku:"TEST-01",quantity}]});
      assert.equal((await post("/v1/retail/returns",ordinaryReturn(1),"return-before-pickup")).status,409);
      const ordinary=(quantity)=>({receipt:postedSale.receiptNumber,confirmPhysicalHandover:true,items:[{sku:"TEST-01",quantity}]});
      assert.equal((await post("/v1/retail/pickups",ordinary(1),"ordinary-first")).status,201);
      assert.equal((await (await call(lookupPath,{headers:retailHeaders})).json()).data.pickupStatus,"PARTIAL");
      assert.equal((await post("/v1/retail/handover",ordinary(2),"old-full-after-partial")).status,409);
      assert.equal((await post("/v1/retail/pickups",ordinary(2),"ordinary-over")).status,409);
      assert.equal((await post("/v1/retail/pickups",ordinary(1),"ordinary-second")).status,201);
      assert.equal((await (await call(lookupPath,{headers:retailHeaders})).json()).data.pickupStatus,"COMPLETE");
      const returnResponse=await post("/v1/retail/returns",ordinaryReturn(1),"ordinary-return-001");
      assert.equal(returnResponse.status,201,await returnResponse.clone().text());
      const returnRecord=(await returnResponse.json()).data;
      assert.equal(returnRecord.refundIssued,false);assert.equal(returnRecord.stockRestored,false);
      assert.equal((await (await post("/v1/retail/returns",ordinaryReturn(1),"ordinary-return-001")).json()).idempotentReplay,true);
      assert.equal((await post("/v1/retail/returns",ordinaryReturn(2),"over-return")).status,409);
      assert.equal(await db.DB.prepare("SELECT sum(quantity_delta) AS n FROM stock_movements").first("n"),3);

      assert.equal((await post("/v1/retail/serial-units",{productId:product.id,serial:"test-unit-001",confirmSerialTracking:true},"serial-register-001")).status,201);
      assert.equal((await post("/v1/retail/serial-units",{productId:product.id,serial:"TEST-UNIT-002",confirmSerialTracking:true},"serial-register-002")).status,201);
      assert.equal((await post("/v1/retail/transfers",transfer,"serialized-transfer-block")).status,409);

      assert.equal((await post("/v1/sales",saleBody,"serial-required-sale")).status,409);
      const serialSale=await post("/v1/sales",{...saleBody,items:[{productId:product.id,quantity:2,serials:["TEST-UNIT-001","TEST-UNIT-002"]}]},"serial-sale-001");
      assert.equal(serialSale.status,201,await serialSale.clone().text());
      const reference=(await serialSale.json()).data.receiptNumber;
      const serialLookup="/v1/retail/purchase-lookup?receipt="+reference;
      const before=(await (await call(serialLookup,{headers:retailHeaders})).json()).data;
      assert.equal(before.cashReceiptPrintable,true);
      assert.equal(before.pickupStatus,"NOT_RECORDED");
      assert.equal(before.pickupItems[0].serials.length,2);
      const pickup=(serial)=>({receipt:reference,confirmPhysicalHandover:true,items:[{sku:"TEST-01",quantity:1,...(serial?{serials:[serial]}:{})}]});
      assert.equal((await post("/v1/retail/pickups",pickup(null),"missing-serial-pickup")).status,409);
      assert.equal((await post("/v1/retail/pickups",pickup("WRONG-UNIT"),"wrong-serial-pickup")).status,409);
      const part=await post("/v1/retail/pickups",pickup("TEST-UNIT-001"),"partial-pickup-001");
      assert.equal(part.status,201,await part.clone().text());
      const middle=(await (await call(serialLookup,{headers:retailHeaders})).json()).data;
      assert.equal(middle.pickupStatus,"PARTIAL");assert.equal(middle.pickupItems[0].remaining,1);
      assert.equal((await post("/v1/retail/pickups",pickup("TEST-UNIT-001"),"duplicate-serial-pickup")).status,409);
      assert.equal((await post("/v1/retail/pickups",pickup("TEST-UNIT-001"),"partial-pickup-001")).status,200);
      const complete=await post("/v1/retail/pickups",pickup("TEST-UNIT-002"),"partial-pickup-002");
      assert.equal(complete.status,201,await complete.clone().text());
      const after=(await (await call(serialLookup,{headers:retailHeaders})).json()).data;
      assert.equal(after.pickupStatus,"COMPLETE");assert.equal(after.pickupItems[0].remaining,0);
      const serializedReturn=(serial)=>({receipt:reference,confirmPhysicalReturn:true,reason:"DEFECTIVE",items:[{sku:"TEST-01",quantity:1,serials:[serial]}]});
      assert.equal((await post("/v1/retail/returns",serializedReturn("WRONG-UNIT"),"wrong-serial-return")).status,409);
      assert.equal((await post("/v1/retail/returns",serializedReturn("TEST-UNIT-001"),"serial-return-001")).status,201);
      assert.equal((await post("/v1/retail/returns",serializedReturn("TEST-UNIT-001"),"serial-return-duplicate")).status,409);
      assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM retail_return_serials").first("n"),1);
      const returnView=(await (await call(serialLookup,{headers:retailHeaders})).json()).data;
      assert.equal(returnView.returnItems[0].collected,1);
      assert.equal(returnView.returnItems[0].remaining,1);
      assert.equal(returnView.returnItems[0].serials.find(x=>x.serial==="TEST-UNIT-001").collected,true);

      assert.equal((await post("/v1/retail/pickups",pickup("TEST-UNIT-002"),"over-pickup-001")).status,409);
      assert.equal((await post("/v1/sales",{...saleBody,items:[{productId:product.id,quantity:1,serials:["TEST-UNIT-001"]}]},"duplicate-serial-sale")).status,409);
      assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM retail_pickup_serials").first("n"),2);
      assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM payment_intents").first("n"),2);
    } finally {db.close();db=baseDb;env.DB=db.DB;rmSync(serialFile,{force:true});}

    const handover={receipt:postedSale.receiptNumber,confirmPhysicalHandover:true,items:[{sku:"TEST-01",quantity:2}]};
    assert.equal((await call("/v1/retail/handover",{method:"POST",body:handover,token:null,headers:{...retailHeaders,"idempotency-key":"unauthorized-handover"}})).status,401);
    assert.equal((await call("/v1/retail/handover",{method:"POST",body:handover,token:"synthetic-other",headers:{...retailHeaders,"idempotency-key":"unauthorized-other"}})).status,403);
    assert.equal((await call("/v1/retail/handover",{method:"POST",body:handover,headers:{...retailHeaders,"x-branch-id":"unknown-branch","idempotency-key":"wrong-branch-handover"}})).status,403);
    assert.equal((await post("/v1/retail/handover",{...handover,items:[{sku:"TEST-01",quantity:1}]},"portable-handover-wrong")).status,409);
    assert.equal((await post("/v1/retail/handover",{...handover,confirmPhysicalHandover:false},"portable-handover-unconfirmed")).status,400);
    // A direct bad quantity insert must fail even outside the handler.
    assert.throws(()=>db.sqlite.prepare("INSERT INTO retail_handover_events(id,company_id,branch_id,sale_id,actor_id,idempotency_key,request_fingerprint,items_json) VALUES (?,?,?,?,?,?,?,?)").run("bad-event",data.company.id,data.branch.id,postedSale.id,"synthetic-owner","bad-direct","bad",JSON.stringify([{sku:"TEST-01",quantity:1}])),/HANDOVER_QUANTITIES_MUST_MATCH_SALE/);
    db.sqlite.exec("BEGIN");
    try {
      db.sqlite.exec("UPDATE issued_receipts SET issue_status='VOIDED',voided_by='synthetic-owner',voided_at=CURRENT_TIMESTAMP,void_reason='synthetic reversal test'");
      assert.equal((await post("/v1/retail/handover",handover,"portable-handover-reversed")).status,409);
    } finally {db.sqlite.exec("ROLLBACK");}
    const handoverResponse=await post("/v1/retail/handover",handover,"portable-handover-correct");
    assert.equal(handoverResponse.status,201,await handoverResponse.clone().text());
    const receiptHandover=(await handoverResponse.json()).data;
    assert.equal(receiptHandover.kind,"STAFF_QUANTITY_ACKNOWLEDGEMENT");
    assert.ok(receiptHandover.handoverRecordedAt);
    const retry=await post("/v1/retail/handover",handover,"portable-handover-correct");
    assert.equal(retry.status,200);
    assert.equal((await retry.json()).idempotentReplay,true);
    assert.equal((await post("/v1/retail/handover",{...handover,items:[{sku:"OTHER",quantity:2}]},"portable-handover-correct")).status,409);
    assert.equal((await post("/v1/retail/handover",handover,"portable-handover-duplicate")).status,409);
    assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM retail_handover_events").first("n"),1);
    assert.throws(()=>db.sqlite.exec("DELETE FROM retail_handover_events"),/HANDOVER_APPEND_ONLY/);
    assert.throws(()=>db.sqlite.exec("UPDATE retail_handover_events SET items_json='[]'"),/HANDOVER_APPEND_ONLY/);
    assert.equal((await (await call(lookupPath,{headers:retailHeaders})).json()).data.handoverRecordedAt,receiptHandover.handoverRecordedAt);
    assert.equal(await db.DB.prepare("SELECT sum(quantity_delta) AS n FROM stock_movements").first("n"),3);
    assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM payment_intents").first("n"),1);


    assert.equal((await post("/v1/sales", { ...saleBody, items: [{ productId: product.id, quantity: 4 }] }, "portable-sale-002")).status, 409);
    assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM payment_intents WHERE provider_code <> 'CASH'").first("n"), 0);
    assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM payment_intents WHERE provider_code='CASH' AND amount=3000 AND status='SUCCEEDED'").first("n"), 1);
    // Capture the real synthetic business database under an exclusive SQLite
    // transaction, then restore an independently verified encrypted copy.
    chmodSync(file,0o600);
    const key=randomBytes(32).toString("hex");
    const first=join(dir,"copy-a"),second=join(dir,"copy-b");
    for(const path of [first,second])mkdirSync(path,{mode:0o700});
    db.sqlite.exec("BEGIN IMMEDIATE");
    try{assert.throws(()=>createAtlasArchive({database:file,key}),/locked|busy/i);}
    finally{db.sqlite.exec("ROLLBACK");}
    db.close();db=null;
    const receipt=publishAtlasBackup({database:file,key,directories:[first,second]});
    assert.equal(receipt.copies,2);
    assert.deepEqual(verifyAtlasCopies({directories:[first,second],digest:receipt.digest}),{digest:receipt.digest,copies:2,verified:true});
    const broken=join(first,receipt.digest+".atlas-backup");
    const encrypted=readFileSync(broken);
    assert.equal(encrypted.includes(Buffer.from("Synthetic Company")),false);
    const corrupted=Buffer.from(encrypted);corrupted[20]^=1;writeFileSync(broken,corrupted);
    assert.throws(()=>verifyAtlasCopies({directories:[first,second],digest:receipt.digest}),/digest mismatch/);
    const copied=join(dir,"restored.sqlite");
    assert.throws(()=>restoreAtlasBackup({directory:second,database:copied,key:randomBytes(32).toString("hex"),digest:receipt.digest}),/authenticate|bad decrypt/i);
    assert.equal(existsSync(copied),false);
    assert.equal(restoreAtlasBackup({directory:second,database:copied,key,digest:receipt.digest}).restoreVerified,true);
    assert.throws(()=>restoreAtlasBackup({directory:second,database:copied,key,digest:receipt.digest}),/EEXIST/);
    db = openRehearsalDatabase(copied);
    env.DB = db.DB;
    assert.equal((await call("/health")).status, 200);
    assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM sales").first("n"), 1);
    assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM issued_receipts").first("n"), 1);
    assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM receipt_events WHERE event_type='ISSUED'").first("n"), 1);
    assert.equal(await db.DB.prepare("SELECT sum(quantity_delta) AS n FROM stock_movements").first("n"), 3);

    assert.deepEqual(db.sqlite.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(await db.DB.prepare("SELECT expected_closing_amount AS n FROM cash_sessions WHERE id=?1").bind(session.id).first("n"),3000);
    const replayAfterRestore=await post("/v1/sales",saleBody,"portable-sale-001");
    assert.equal((await replayAfterRestore.json()).idempotentReplay,true);
    assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM sales").first("n"),1);
    const readOnly = openRehearsalDatabase(copied, { readOnly: true });
    try {
      await assert.rejects(readOnly.DB.prepare("DELETE FROM sales").run(), /readonly/);
      assert.equal(await readOnly.DB.prepare("SELECT count(*) AS n FROM sales").first("n"), 1);
    } finally { readOnly.close(); }
    // Host uses the same real backend and restored synthetic business data.
    const host = createReadOnlyAtlasHost({
      database: copied, oidOrigin: "https://identity.local.invalid",
      fetchImpl: async (url, options) => {
        assert.equal(url.href, "https://identity.local.invalid/auth/verify");
        assert.equal(options.redirect, "error");
        const token = options.headers.authorization;
        if (token === "Bearer synthetic-outage") return new Response(null, { status: 503 });
        return OID.fetch(new Request("https://oid/auth/verify", { headers: options.headers }));
      },
    });
    try {
      const base = await host.listen();
      const http = (path, token = "synthetic-owner", options = {}) => fetch(base + path, { ...options, headers: { "x-company-id": data.company.id, "x-branch-id": data.branch.id, ...(token ? { authorization: "Bearer " + token } : {}), ...options.headers } });
      assert.equal((await http("/health", null)).status, 200);
      const capabilities = await (await http("/v1/capabilities", null)).json();
      assert.equal(capabilities.product, "Atlas");
      assert.equal(capabilities.readOnly, true);
      assert.equal(capabilities.salesPostingEnabled, false);
      assert.equal((await http("/v1/me", null)).status, 401);
      assert.equal((await http("/v1/me", "invalid")).status, 401);
      assert.equal((await http("/v1/me", "synthetic-outage")).status, 503);
      assert.equal((await http("/v1/products", "synthetic-other")).status, 403);
      const products = await http("/v1/products");
      assert.equal(products.status, 200, await products.clone().text());
      assert.equal((await products.json()).data[0].sku, "TEST-01");
      const overview = await http("/v1/overview");
      assert.equal(overview.status, 200);
      assert.equal((await overview.json()).data.sales.completedAmountUGX, 3000);
      const restoredPurchase = await http(lookupPath);
      assert.equal(restoredPurchase.status, 200, await restoredPurchase.clone().text());
      assert.deepEqual((await restoredPurchase.json()).data,{...purchase,handoverRecordedAt:receiptHandover.handoverRecordedAt,lastPickupAt:receiptHandover.handoverRecordedAt,pickupStatus:"COMPLETE",pickupAllowed:false,pickupItems:[{sku:"TEST-01",quantity:2,collected:2,remaining:0,serials:[]}],returnAllowed:true,returnItems:[{sku:"TEST-01",quantity:2,collected:0,remaining:2,serials:[]}]});
      assert.equal((await http(lookupPath,"synthetic-other")).status,403);
      assert.equal((await http("/v1/sales", "synthetic-owner", { method: "POST" })).status, 405);
      assert.equal((await http("/v1/customers")).status, 404);
      assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM sales").first("n"), 1);
    assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM issued_receipts").first("n"), 1);
    assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM receipt_events WHERE event_type='ISSUED'").first("n"), 1);
    const restoredReceiptRecord = await db.DB.prepare("SELECT receipt_snapshot_json FROM issued_receipts").first();
    assert.equal(JSON.parse(restoredReceiptRecord.receipt_snapshot_json).receiptNumber,postedSale.receiptNumber);
    assert.equal(restoredReceiptRecord.receipt_snapshot_json.includes("cost"),false);
    } finally { await host.close(); }

  } finally { db?.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("OID adapter rejects unsafe origins and oversized or invalid identity responses", async () => {
  for (const url of ["http://remote.invalid", "https://user:secret@host.invalid", "https://host.invalid/path", "https://host.invalid/?q=1"]) {
    assert.throws(() => oidVerificationBinding(url), /explicit HTTPS origin/);
  }
  const request = new Request("https://oid/auth/verify", { headers: { authorization: "Bearer synthetic" } });
  for (const response of [Response.json({ text: "x".repeat(17000) }), new Response("not JSON"), new Response(null, { status: 302 })]) {
    const adapter = oidVerificationBinding("http://127.0.0.1:9999", async () => response);
    assert.equal((await adapter.fetch(request)).status, 503);
  }
});

test("Atlas archive refuses a non-rehearsal database, unsafe file modes and migration drift",()=>{
  const root=mkdtempSync(join(tmpdir(),"atlas-refusal-")),file=join(root,"data.sqlite"),key=randomBytes(32).toString("hex");
  let db;
  try{
    db=openRehearsalDatabase(file);db.sqlite.exec("CREATE TABLE unrelated(id INTEGER)");db.close();db=null;
    chmodSync(file,0o600);
    assert.throws(()=>createAtlasArchive({database:file,key}),/marker/i);
    assert.throws(()=>createReadOnlyAtlasHost({database:file,oidOrigin:"http://127.0.0.1:9999"}),/marker/i);
    rmSync(file);db=openRehearsalDatabase(file);bootstrapRehearsal(db.sqlite);db.close();db=null;
    chmodSync(file,0o644);assert.throws(()=>createAtlasArchive({database:file,key}),/Unsafe/);
    chmodSync(file,0o600);
    db=openRehearsalDatabase(file);db.sqlite.prepare("UPDATE opoint_schema_migrations SET checksum_sha256=? WHERE version=?").run("0".repeat(64),"0015_reconciliation_null_provider_scope");db.close();db=null;
    assert.throws(()=>createAtlasArchive({database:file,key}),/migration ledger mismatch/);
  }finally{db?.close();rmSync(root,{recursive:true,force:true});}
});

test("Atlas operator recovery requires private config and key, verifies copies and restores without overwrite",()=>{
  const root=mkdtempSync(join(tmpdir(),"atlas-operator-"));
  const [file,keyFile,config,one,two,restored]=["data.sqlite","key","config.json","one","two","restored.sqlite"].map(x=>join(root,x));
  const key=randomBytes(32).toString("hex");
  for(const d of [one,two])mkdirSync(d,{mode:0o700});
  writeFileSync(keyFile,key,{mode:0o600});
  const configure=value=>writeFileSync(config,JSON.stringify(value),{mode:0o600});
  const db=openRehearsalDatabase(file);
  try{bootstrapRehearsal(db.sqlite);}finally{db.close();}
  try{
    chmodSync(file,0o600);
    configure({database:file,keyFile,directories:[one,two]});
    chmodSync(keyFile,0o644);assert.throws(()=>runAtlasRecovery("backup",config),/Unsafe/);chmodSync(keyFile,0o600);
    const receipt=runAtlasRecovery("backup",config);
    configure({directories:[one,two],digest:receipt.digest});
    assert.deepEqual(runAtlasRecovery("verify",config),{digest:receipt.digest,copies:2,verified:true});
    configure({database:restored,directory:two,keyFile,digest:receipt.digest});
    assert.equal(runAtlasRecovery("restore",config).restoreVerified,true);
    assert.throws(()=>runAtlasRecovery("restore",config),/EEXIST/);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test("Atlas archive and writer share one exclusive marker and reject hard-link aliases",async()=>{
  const root=mkdtempSync(join(tmpdir(),"atlas-exclusive-")),file=join(root,"atlas.sqlite"),alias=join(root,"alias.sqlite"),key=randomBytes(32).toString("hex");
  let db,host;
  try{
    db=openRehearsalDatabase(file);bootstrapRehearsal(db.sqlite);db.close();db=null;
    chmodSync(file,0o600);
    mkdirSync(file+".writer",{mode:0o700});
    assert.throws(()=>createAtlasArchive({database:file,key}),/Stop and checkpoint/);
    assert.throws(()=>createBranchManagementAtlasHost({database:file,oidOrigin:"http://127.0.0.1:12345"}),/EEXIST/);
    rmdirSync(file+".writer");
    linkSync(file,alias);
    assert.throws(()=>createAtlasArchive({database:file,key}),/hard links/);
    assert.equal(existsSync(file+".writer"),false);
    assert.throws(()=>createBranchManagementAtlasHost({database:alias,oidOrigin:"http://127.0.0.1:12345"}),/Private synthetic writer/);
    unlinkSync(alias);
    assert.ok(createAtlasArchive({database:file,key}).digest);
    assert.equal(existsSync(file+".writer"),false);
    host=createBranchManagementAtlasHost({database:file,oidOrigin:"http://127.0.0.1:12345"});
    const origin=await host.listen();
    assert.equal((await fetch(origin+"/v1/products",{method:"POST",body:"{}"})).status,405);
    assert.throws(()=>createAtlasArchive({database:file,key}),/Stop and checkpoint/);
    await host.close();
    await assert.rejects(host.listen(),/closed/);
    assert.ok(createAtlasArchive({database:file,key}).digest);
  }finally{await host?.close();db?.close();rmSync(root,{recursive:true,force:true});}
});


test("clean production-shaped installation accepts only Otya Core Limited and keeps operations locked until legal review", async () => {
  const db = openRehearsalDatabase();
  try {
    bootstrapRehearsal(db.sqlite);
    const env = { DB: db.DB, ENVIRONMENT: "production", OTYAPOINT_BOOTSTRAP_OWNER_ID: "founder", OID: {
      async fetch(request) {
        const subject = request.headers.get("authorization")?.slice(7);
        return Response.json({ ok: true, user_id: subject, email: subject + "@local.invalid", email_verified: true });
      },
    } };
    const call = (path, body, subject = "founder", key = "company-setup-001", method = body ? "POST" : "GET") =>
      worker.fetch(new Request("https://opoint.invalid" + path, {
        method, headers: { authorization: "Bearer " + subject, "content-type": "application/json", "idempotency-key": key },
        ...(body ? {body: JSON.stringify(body)} : {}),
      }), env);
    const payload = {displayName: "Otya Core Limited", legalName: "Otya Core Limited", branchName: "Lwengo Main Branch", ownerName: "Synthetic Founder"};
    assert.equal((await call("/v1/companies", payload, "other-user")).status, 403);
    assert.equal((await call("/v1/companies", {...payload, legalName: "Another company"})).status, 400);
    assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM companies").get().n, 0);
    const created = await call("/v1/companies", payload);
    assert.equal(created.status, 201, await created.clone().text());
    const company = (await created.json()).data.company;
    assert.equal(company.legalName, "Otya Core Limited");
    assert.equal(company.status, "SETUP");
    assert.equal((await call("/v1/companies", payload, "founder", "company-setup-002")).status, 409);
    assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM companies").get().n, 1);
    const scope = "?companyId=" + company.id;
    const mismatch = await call("/v1/governance/legal-profile" + scope, {registeredName:"Another company"}, "founder", "profile-001", "PUT");
    assert.equal(mismatch.status, 400, await mismatch.clone().text());
    assert.equal((await mismatch.json()).error, "company_identity_mismatch");
    assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM company_legal_profiles").get().n, 0);
    const saved = await call("/v1/governance/legal-profile" + scope, {registeredName:"Otya Core Limited", jurisdictionCode:"UG"}, "founder", "profile-002", "PUT");
    assert.equal(saved.status, 200, await saved.clone().text());
    const readiness = await call("/v1/governance/activation-readiness" + scope);
    assert.equal(readiness.status, 200, await readiness.clone().text());
    assert.equal((await readiness.json()).data.readyToActivate, false);
    assert.equal(db.sqlite.prepare("SELECT status FROM companies").get().status, "SETUP");
  } finally { db.close(); }
});

