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
    const OID = { async fetch(req) {
      assert.equal(new URL(req.url).hostname, "oid");
      assert.equal(new URL(req.url).pathname, "/auth/verify");
      const token = req.headers.get("authorization");
      if (!["Bearer synthetic-owner", "Bearer synthetic-other"].includes(token)) return new Response(null, { status: 401 });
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
    const duplicateProduct = await post("/v1/products", { sku: "test-01", name: "Duplicate", costAmount: 1, sellingAmount: 2 }, "portable-product-02");
    assert.equal(duplicateProduct.status, 409, await duplicateProduct.clone().text());
    assert.equal((await duplicateProduct.json()).error, "product_sku_already_exists");
    assert.equal((await db.DB.prepare("SELECT COUNT(*) AS n FROM products WHERE company_id=?1 AND sku=?2").bind(data.company.id,"TEST-01").first()).n, 1);
    assert.equal((await db.DB.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE company_id=?1 AND action='PRODUCT_CREATED'").bind(data.company.id).first()).n, 1);
    const stockResponse = await post("/v1/stock/opening", { productId: product.id, quantity: 5, reason: "Synthetic opening stock" }, "portable-stock-001");
    assert.equal(stockResponse.status, 201, await stockResponse.clone().text());
    const drawer = await db.DB.prepare("SELECT id FROM cash_accounts WHERE company_id=?1").bind(data.company.id).first();
    const sessionResponse = await post("/v1/cash/sessions", { cashAccountId: drawer.id, openingAmount: 0 }, "portable-session-01");
    assert.equal(sessionResponse.status, 201, await sessionResponse.clone().text());
    const session = (await sessionResponse.json()).data;
    const saleBody = { paymentMethod: "CASH", cashSessionId: session.id, items: [{ productId: product.id, quantity: 2 }] };
    const saleResponse = await post("/v1/sales", saleBody, "portable-sale-001");
    assert.equal(saleResponse.status, 201, await saleResponse.clone().text());
    const postedSale = (await saleResponse.json()).data;
    const lookupPath = "/v1/retail/purchase-lookup?receipt=" + encodeURIComponent(postedSale.receiptNumber);
    const purchaseResponse = await call(lookupPath, { headers: retailHeaders });
    assert.equal(purchaseResponse.status, 200, await purchaseResponse.clone().text());
    const purchase = (await purchaseResponse.json()).data;
    assert.equal(purchase.paymentState, "CASH_RECORDED");
    assert.equal(purchase.customerLinked, false);
    assert.equal(purchase.totalAmount, 3000);
    assert.deepEqual(purchase.items, [{sku:"TEST-01",name:"Synthetic item",quantity:2,unitPrice:1500,total:3000}]);
    assert.equal(purchase.receiptStatus, "ISSUED");
    assert.equal(await db.DB.prepare("SELECT id FROM issued_receipts WHERE source_id=?1").bind(postedSale.id).first("id"), postedSale.issuedReceiptId);
    assert.equal(JSON.stringify(purchase).includes("cost"), false);
    assert.equal((await call(lookupPath, {headers})).status, 400);
    assert.equal((await call(lookupPath, {headers:retailHeaders,token:"synthetic-other"})).status, 403);
    assert.equal((await call(lookupPath, {headers:{...headers,"x-branch-id":"unknown-branch"}})).status, 403);
    assert.equal((await call("/v1/retail/purchase-lookup?receipt=NOT-FOUND", {headers:retailHeaders})).status, 404);
    assert.equal((await call(lookupPath+"&receipt=OTHER", {headers:retailHeaders})).status, 400);
    const saleReplay = await post("/v1/sales", saleBody, "portable-sale-001");
    assert.ok([200, 201].includes(saleReplay.status), await saleReplay.clone().text());
    const replayBody = await saleReplay.json();
    assert.equal(replayBody.idempotentReplay, true);
    assert.equal(replayBody.data.issuedReceiptId, postedSale.issuedReceiptId);
    assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM issued_receipts").first("n"), 1);
    assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM sales").first("n"), 1);
    assert.equal(await db.DB.prepare("SELECT sum(quantity_delta) AS n FROM stock_movements").first("n"), 3);
    assert.equal(await db.DB.prepare("SELECT expected_closing_amount AS n FROM cash_sessions WHERE id=?1").bind(session.id).first("n"), 3000);
    const journals = await db.DB.prepare("SELECT e.id,e.status,SUM(l.debit_amount) AS debit,SUM(l.credit_amount) AS credit FROM journal_entries e JOIN journal_lines l ON e.id=l.journal_entry_id GROUP BY e.id").all();
    assert.equal(journals.results.length, 2);
    assert.ok(journals.results.every(row => row.status === "POSTED" && row.debit === row.credit && row.debit > 0));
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
    assert.equal(await db.DB.prepare("SELECT sum(quantity_delta) AS n FROM stock_movements").first("n"), 3);

    assert.deepEqual(db.sqlite.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(await db.DB.prepare("SELECT expected_closing_amount AS n FROM cash_sessions WHERE id=?1").bind(session.id).first("n"),3000);
    const replayAfterRestore=await post("/v1/sales",saleBody,"portable-sale-001");
    const restoredReplay = await replayAfterRestore.json();
    assert.equal(restoredReplay.idempotentReplay,true);
    assert.equal(restoredReplay.data.issuedReceiptId, postedSale.issuedReceiptId);
    assert.equal(await db.DB.prepare("SELECT id FROM issued_receipts WHERE source_id=?1").bind(postedSale.id).first("id"), postedSale.issuedReceiptId);
    assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM issued_receipts").first("n"),1);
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
      assert.deepEqual((await restoredPurchase.json()).data,purchase);
      assert.equal((await http(lookupPath,"synthetic-other")).status,403);
      assert.equal((await http("/v1/sales", "synthetic-owner", { method: "POST" })).status, 405);
      assert.equal((await http("/v1/customers")).status, 404);
      assert.equal(await db.DB.prepare("SELECT count(*) AS n FROM sales").first("n"), 1);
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
