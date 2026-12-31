// Explicit source integration rehearsal: no network, provider traffic, real phone,
// production credentials or database. Test the actual OID recipient handler,
// OEnd API gateway and Atlas sale/receipt runtime. Only /auth/verify and /auth/me
// identity transport are simulated using real JWT verification and fixture rows.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync,writeFileSync,mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { stripTypeScriptTypes } from "node:module";
const atlas=resolve(fileURLToPath(new URL("../",import.meta.url)));
if (!process.env.OTYA_OEND_SOURCE) throw new Error("Set OTYA_OEND_SOURCE to the reviewed OEnd checkout containing the OID receipt consent implementation.");
const oid=resolve(process.env.OTYA_OEND_SOURCE);
const gateway=oid;
const load=async (base,path)=>import(pathToFileURL(join(base,path)));
const {default:worker}=await load(atlas,"backend/src/index.mjs");
const {openRehearsalDatabase}=await load(atlas,"backend/portable/sqlite-d1.mjs");
const {bootstrapRehearsal}=await load(atlas,"backend/portable/bootstrap.mjs");
const {dispatchVersionedApiRequest}=await load(gateway,"src/lib/api-gateway.mjs");
const temp=mkdtempSync(join(tmpdir(),"atlas-v1-receipt-"));
let handler,signJwt,verifyJwt;
try {
  for(const name of ["crypto","db","egosms","bounded-json","client-receipt-recipient"]) {
    const source=readFileSync(join(oid,"auth-worker/src",name+".ts"),"utf8");
    writeFileSync(join(temp,name+".mjs"),stripTypeScriptTypes(source)
      .replace(/from (['"])\.\/(crypto|db|egosms|bounded-json)\1/g,(_,q,p)=>'from '+q+'./'+p+'.mjs'+q));
  }
  ({ handleClientReceiptRecipient:handler }=await load(temp,"client-receipt-recipient.mjs"));
  ({signJwt,verifyJwt}=await load(temp,"crypto.mjs"));
} finally {rmSync(temp,{recursive:true,force:true});}
test("V1 gateway → real OID receipt consent → real Atlas sale → rightful customer history",async()=>{
  const oidDb=new DatabaseSync(":memory:");
  const atlasDb=openRehearsalDatabase();
  const serviceToken="synthetic-fixture-receipt-capability";
  const phone="+256700000001";
  let resolutionCalls=0,oidUnavailable=false;
  try {
    oidDb.exec(`PRAGMA foreign_keys=ON;
      CREATE TABLE users(id TEXT PRIMARY KEY,is_verified INTEGER,phone_number TEXT UNIQUE,phone_verified_at TEXT,phone_verification_method TEXT,email TEXT);
      CREATE TABLE auth_otp_rate_limits(bucket_key TEXT PRIMARY KEY,window_started_at INTEGER,request_count INTEGER,updated_at TEXT);
      INSERT INTO users VALUES('owner',1,NULL,NULL,NULL,'owner@local.invalid'),('a',1,'+256700000001','2026-12-20T09:00:00Z','egosms','a@local.invalid'),('b',1,'+256700000002','2026-12-20T09:00:00Z','egosms','b@local.invalid');`);
    oidDb.exec(readFileSync(join(oid,"auth-worker/migrations/20261223_client_receipt_preferences.sql"),"utf8"));
    const AUTH_DB={prepare(q){let args=[];return {bind(...a){args=a;return this},async first(){return oidDb.prepare(q).get(...args)??null},async all(){return {results:oidDb.prepare(q).all(...args)}},async run(){return {meta:{changes:Number(oidDb.prepare(q).run(...args).changes)}}}}}};
    const oidEnv={AUTH_DB,AUTH_JWT_SECRET:"synthetic-fixture-signing-secret",CLIENT_RECEIPT_SERVICE_TOKEN:serviceToken,CLIENT_AUTOMATIC_RECEIPTS_ENABLED:"true"};
    const token=async sub=>signJwt({sub,email:null,iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+600},oidEnv.AUTH_JWT_SECRET);
    const OID={async fetch(req){
      const path=new URL(req.url).pathname;
      if(path==="/internal/atlas/receipt-recipient"){resolutionCalls++;if(oidUnavailable)return new Response(null,{status:503});}
      const response=await handler(req,oidEnv);
      if(response)return response;
      if(!["/auth/verify","/auth/me"].includes(path))return new Response(null,{status:404});
      const header=req.headers.get("authorization")||"";
      const claims=header.startsWith("Bearer ")?await verifyJwt(header.slice(7),oidEnv.AUTH_JWT_SECRET):null;
      const u=claims?.sub?oidDb.prepare("SELECT * FROM users WHERE id=?").get(claims.sub):null;
      if(!u)return new Response(null,{status:401});
      if(path==="/auth/verify")return Response.json({ok:true,user_id:u.id,email:u.email,email_verified:u.is_verified===1});
      return Response.json({ok:true,user:{id:u.id,is_verified:u.is_verified,phone_verified:!!u.phone_verified_at}});
    }};
    bootstrapRehearsal(atlasDb.sqlite);
    const atlasEnv={DB:atlasDb.DB,OID,OTYAPOINT_BOOTSTRAP_OWNER_ID:"owner",PAYMENT_EXECUTION_ENABLED:"false",PROVIDER_EXECUTION_ENABLED:"false",CLIENT_AUTOMATIC_RECEIPTS_ENABLED:"true",CLIENT_RECEIPT_HISTORY_ENABLED:"true",CLIENT_RECEIPT_SERVICE_TOKEN:serviceToken};
    const bindings={AUTH:OID,OPOINT_API:{fetch:r=>worker.fetch(r,atlasEnv)}};
    const call=async(path,{actor="owner",method="GET",body,headers={}}={})=>dispatchVersionedApiRequest(new Request("https://api.otya.site"+path,{
      method,headers:{authorization:"Bearer "+await token(actor),...headers,...(body===undefined?{}:{"content-type":"application/json"})},...(body===undefined?{}:{body:JSON.stringify(body)})
    }),bindings);
    const pref=(actor,enabled)=>call("/v1/auth/client/receipts/preference",{actor,method:"PATCH",body:{enabled}});
    const history=(actor,query="")=>call("/v1/atlas/client/receipts"+query,{actor});
    assert.equal((await pref("a",true)).status,200);
    assert.equal((await pref("b",false)).status,200);
    const unauthorized=await call("/v1/auth/internal/atlas/receipt-recipient",{method:"POST",body:{phone_number:phone,branch_id:"branch"},headers:{"x-otya-service":"atlas-receipts","x-otya-service-token":serviceToken}});
    assert.equal(unauthorized.status,404);
    const created=await call("/v1/atlas/companies",{method:"POST",headers:{"idempotency-key":"receipt-company-01"},body:{displayName:"Synthetic Retail",branchName:"Main",ownerName:"Owner"}});
    assert.equal(created.status,201,await created.clone().text());
    const {data}=await created.json();
    atlasDb.sqlite.prepare("UPDATE companies SET status='ACTIVE' WHERE id=?").run(data.company.id);
    const headers={"x-company-id":data.company.id,"x-branch-id":data.branch.id};
    const post=(path,body,key,actor="owner")=>call("/v1/atlas"+path,{method:"POST",actor,body,headers:{...headers,"idempotency-key":key}});
    const p=await post("/products",{sku:"RECEIPT-01",name:"Synthetic item",costAmount:1000,sellingAmount:1500},"receipt-product-01");
    assert.equal(p.status,201,await p.clone().text());
    const product=(await p.json()).data;
    assert.equal((await post("/stock/opening",{productId:product.id,quantity:8,reason:"Synthetic stock"},"receipt-stock-001")).status,201);
    const drawer=await atlasDb.DB.prepare("SELECT id FROM cash_accounts WHERE company_id=?1").bind(data.company.id).first();
    const s=await post("/cash/sessions",{cashAccountId:drawer.id,openingAmount:0},"receipt-session-01");
    assert.equal(s.status,201,await s.clone().text());
    const session=(await s.json()).data;
    const sale={paymentMethod:"CASH",cashSessionId:session.id,items:[{productId:product.id,quantity:1}],customerPhone:phone,customerReceiptRequested:true,expectedTotalAmount:1500};
    assert.equal((await post("/sales",sale,"receipt-bad-001","a")).status,403);
    assert.equal((await post("/sales",{...sale,expectedTotalAmount:1000},"receipt-total-mismatch")).status,409);
    assert.equal(atlasDb.sqlite.prepare("SELECT count(*) AS n FROM sales").get().n,0);
    assert.equal(resolutionCalls,0);
    const issue=await post("/sales",sale,"receipt-sale-001");
    assert.equal(issue.status,201,await issue.clone().text());
    const first=(await issue.json()).data;
    const mine=await history("a");
    assert.equal(mine.status,200,await mine.clone().text());
    assert.match(mine.headers.get("cache-control"),/no-store/);
    assert.equal((await mine.json()).receipts[0].receiptNumber,first.receiptNumber);
    assert.deepEqual((await (await history("b")).json()).receipts,[]);
    // A customer cannot set a foreign identity or query by receipt ID.
    assert.equal((await history("b","?subject=a")).status,400);
    assert.equal((await history("b","?after="+first.issuedReceiptId)).status,400);
    const replay=await post("/sales",{...sale,customerPhone:"0700 000 001"},"receipt-sale-001");
    assert.ok([200,201].includes(replay.status));
    assert.equal((await replay.json()).idempotentReplay,true);
    assert.equal(resolutionCalls,1);
    // Consent revocation affects future matching, not reassignment of old receipts.
    assert.equal((await pref("a",false)).status,200);
    assert.equal((await post("/sales",sale,"receipt-sale-002")).status,201);
    assert.equal(atlasDb.sqlite.prepare("SELECT count(*) AS n FROM customer_receipt_owners").get().n,1);
    oidDb.exec("UPDATE users SET phone_number='+256700000009',phone_verified_at='2026-12-22T09:00:00Z' WHERE id='a'; UPDATE users SET phone_number='+256700000001',phone_verified_at='2026-12-22T09:00:00Z' WHERE id='b';");
    assert.equal((await post("/sales",sale,"receipt-sale-003")).status,201);
    assert.equal(atlasDb.sqlite.prepare("SELECT count(*) AS n FROM customer_receipt_owners").get().n,1);
    assert.equal((await pref("b",true)).status,200);
    const second=await post("/sales",sale,"receipt-sale-004");
    assert.equal(second.status,201);
    const next=(await second.json()).data;
    assert.equal((await (await history("b")).json()).receipts[0].receiptNumber,next.receiptNumber);
    assert.equal((await (await history("a")).json()).receipts[0].receiptNumber,first.receiptNumber);
    oidUnavailable=true;
    assert.equal((await post("/sales",sale,"receipt-sale-005")).status,201);
    assert.equal(atlasDb.sqlite.prepare("SELECT count(*) AS n FROM customer_receipt_owners").get().n,2);
    // Actual ledger and receipt state contain no phone in issued snapshot or retry metadata.
    for(const table of ["issued_receipts","idempotency_records"])
      for(const row of atlasDb.sqlite.prepare("SELECT * FROM "+table).all())assert.doesNotMatch(JSON.stringify(row),/256700000001/);
  } finally {atlasDb.close();oidDb.close();}
});
