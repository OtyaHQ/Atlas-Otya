import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { dispatchGuestReceiptNotice, redeemGuestReceipt, handleGuestReceiptInternal } from '../src/guest-receipt-links.mjs';
const now=1798548000,scope={companyId:'co',branchId:'branch',actorId:'staff',authorizedRetail:true};
const input={channel:'PRINT_SMS',customerConfirmed:true,phoneConfirmed:true,phone:'+256 700 000 000',receiptReference:'OTY-FIXTURE'};
const snapshot={version:1,receiptNumber:'OTY-FIXTURE',currency:'UGX',paymentMethod:'CASH',subtotalAmount:3000,discountAmount:0,taxAmount:0,totalAmount:3000,lines:[{name:'Cable',quantity:2,unitPriceAmount:1500,discountAmount:0,lineTotalAmount:3000}]};
function fixture(){
  const sqlite=new DatabaseSync(':memory:');sqlite.exec(`PRAGMA foreign_keys=ON;CREATE TABLE companies(id TEXT,display_name TEXT);CREATE TABLE branches(company_id TEXT,id TEXT,name TEXT,UNIQUE(company_id,id));CREATE TABLE sales(company_id TEXT,id TEXT,branch_id TEXT,receipt_number TEXT,status TEXT,currency TEXT,total_amount INTEGER,completed_at TEXT,customer_id TEXT,subtotal_amount INTEGER,discount_amount INTEGER,tax_amount INTEGER);CREATE TABLE issued_receipts(id TEXT,company_id TEXT,branch_id TEXT,source_type TEXT,source_id TEXT,receipt_kind TEXT,issue_status TEXT,receipt_number TEXT,currency TEXT,total_amount INTEGER,issued_at TEXT,receipt_snapshot_json TEXT,UNIQUE(company_id,id));CREATE TABLE journal_entries(company_id TEXT,branch_id TEXT,source_type TEXT,source_id TEXT,status TEXT,currency TEXT);CREATE TABLE sale_lines(company_id TEXT,sale_id TEXT,sku_snapshot TEXT,name_snapshot TEXT,quantity INTEGER,unit_price_amount INTEGER,line_total_amount INTEGER);CREATE TABLE sale_payments(company_id TEXT,sale_id TEXT,payment_intent_id TEXT,allocated_amount INTEGER);CREATE TABLE payment_intents(company_id TEXT,id TEXT,provider_code TEXT,status TEXT,amount INTEGER,branch_id TEXT,source_type TEXT,source_id TEXT,operation_type TEXT,currency TEXT);CREATE TABLE payment_reversals(company_id TEXT,payment_intent_id TEXT,status TEXT);
  INSERT INTO companies VALUES ('co','Example Shop');INSERT INTO branches VALUES ('co','branch','Branch 1'),('co','other','Other');INSERT INTO sales VALUES ('co','sale','branch','OTY-FIXTURE','COMPLETED','UGX',3000,'2026-12-29 12:30:00',NULL,3000,0,0);INSERT INTO journal_entries VALUES ('co','branch','RETAIL_SALE','sale','POSTED','UGX');INSERT INTO sale_lines VALUES ('co','sale','C-1','Cable',2,1500,3000);INSERT INTO sale_payments VALUES ('co','sale','payment',3000);INSERT INTO payment_intents VALUES ('co','payment','CASH','SUCCEEDED',3000,'branch','SALE','sale','COLLECTION','UGX');`);
  sqlite.prepare("INSERT INTO issued_receipts VALUES ('receipt','co','branch','SALE','sale','RETAIL_SALE','ISSUED','OTY-FIXTURE','UGX',3000,'2026-12-29 12:30:00',?)").run(JSON.stringify(snapshot));
  sqlite.exec(readFileSync(new URL('../schema/proposals/guest-receipt-links.sql',import.meta.url),'utf8'));
  const DB={prepare(sql){return {bind(...values){const a=Object.fromEntries(values.map((v,i)=>['?'+(i+1),v]));const s=sqlite.prepare(sql);return {async first(){return s.get(a)||null},async run(){return {meta:{changes:s.run(a).changes}}}}}}}};
  const sends=[];const sender=async data=>{sends.push(data);return {accepted:true}};
  const env={DB,GUEST_RECEIPT_LINKS_ENABLED:'true'};
  const dispatch=(i=input,s=scope,send=sender,e=env)=>dispatchGuestReceiptNotice(e,s,i,send,now);
  const open=(token,reference=input.receiptReference,time=now,e=env)=>redeemGuestReceipt(new Request('https://local.invalid/guest-receipts',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token,reference})}),e,time);
  return {sqlite,env,sends,dispatch,open};
}
test('one confirmed guest SMS, fragment capability, printed reference, safe receipt, no phone or token in grant',async()=>{
 const f=fixture();try{
   assert.equal((await f.dispatch()).status,'ACCEPTED');assert.equal(f.sends.length,1);
   const sms=f.sends[0];const token=sms.message.split('#')[1];assert.match(token,/^[A-Za-z0-9_-]{32}$/);assert.ok(sms.message.length<=160);assert.ok(!sms.message.includes('OTY-FIXTURE'));assert.ok(!sms.message.includes('3000'));assert.equal(sms.phone,'+256700000000');
   const grant=f.sqlite.prepare('SELECT * FROM guest_receipt_links').get();assert.match(grant.token_digest,/^[a-f0-9]{64}$/);assert.ok(!JSON.stringify(grant).includes(token));assert.ok(!JSON.stringify(grant).includes('700000000'));
   const wrong=await f.open(token,'OTY-WRONG');assert.equal(wrong.status,404);
   const ok=await f.open(token);assert.equal(ok.status,200);assert.equal(ok.headers.get('cache-control'),'private, no-store, max-age=0');assert.equal((await ok.json()).receipt.total,3000);
   assert.equal((await f.dispatch()).status,'NOT_RESERVED');assert.equal(f.sends.length,1);
 }finally{f.sqlite.close()}
});
test('no consent, wrong branch, disabled, no mobile number, or unissued/voided sale never sends',async()=>{
 const f=fixture();try{
 for(const x of [{...input,customerConfirmed:false},{...input,phoneConfirmed:false},{...input,channel:'APP'},{...input,phone:'invalid'}])assert.notEqual((await f.dispatch(x)).status,'ACCEPTED');
 assert.equal((await f.dispatch(input,{...scope,authorizedRetail:false})).status,'NOT_REQUESTED');assert.equal((await f.dispatch(input,{...scope,branchId:'other'})).status,'RECEIPT_UNAVAILABLE');
 assert.equal((await f.dispatch(input,scope,undefined,{...f.env,GUEST_RECEIPT_LINKS_ENABLED:'false'})).status,'NOT_REQUESTED');
 f.sqlite.exec("UPDATE issued_receipts SET issue_status='VOIDED'");assert.equal((await f.dispatch()).status,'RECEIPT_UNAVAILABLE');assert.equal(f.sends.length,0);
 }finally{f.sqlite.close()}
});
test('duplicate simultaneous delivery is reserved once; ambiguous send cannot retry',async()=>{
 const f=fixture();try{
 let calls=0;const sender=async()=>{calls++;throw Error('ambiguous')};const values=await Promise.all([f.dispatch(input,scope,sender),f.dispatch(input,scope,sender)]);assert.equal(calls,1);assert.deepEqual(values.map(x=>x.status).sort(),['DELIVERY_UNKNOWN','NOT_RESERVED']);assert.equal((await f.dispatch()).status,'NOT_RESERVED');
 }finally{f.sqlite.close()}
});
test('guest grants expire, lock after five failed paper references, and revocation / void prevent viewing',async()=>{
 const f=fixture();try{await f.dispatch();const token=f.sends[0].message.split('#')[1];assert.equal((await f.open(token,input.receiptReference,now+604800)).status,404);
 f.sqlite.exec("UPDATE issued_receipts SET issue_status='VOIDED'");assert.equal((await f.open(token)).status,404);f.sqlite.exec("UPDATE issued_receipts SET issue_status='ISSUED'");
 f.sqlite.exec("UPDATE guest_receipt_links SET revoked_at=1798548000");assert.equal((await f.open(token)).status,404);f.sqlite.exec("UPDATE guest_receipt_links SET revoked_at=NULL");
 for(let n=0;n<5;n++)assert.equal((await f.open(token,'OTY-WRONG')).status,404);assert.equal((await f.open(token)).status,404);assert.equal(f.sqlite.prepare('SELECT failed_attempts FROM guest_receipt_links').get().failed_attempts,5);
 }finally{f.sqlite.close()}
});
test('browser read endpoint rejects query credentials, GET, oversized input and unknown tokens',async()=>{
 const f=fixture();try{assert.equal((await redeemGuestReceipt(new Request('https://local.invalid/guest-receipts'),f.env,now)).status,405);
 assert.equal((await redeemGuestReceipt(new Request('https://local.invalid/guest-receipts?token=x',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}),f.env,now)).status,404);
 assert.equal((await redeemGuestReceipt(new Request('https://local.invalid/guest-receipts',{method:'POST',headers:{'content-type':'application/json'},body:'x'.repeat(1025)}),f.env,now)).status,413);assert.equal((await f.open('A'.repeat(32))).status,404);
 }finally{f.sqlite.close()}
});

test('the private redemption route requires the exact service authority, path and dedicated credential',async()=>{
 const f=fixture();try{await f.dispatch();const token=f.sends[0].message.split('#')[1],secret='fixture-service-secret-'.repeat(2);
 const call=(url,credential)=>handleGuestReceiptInternal(new Request(url,{method:'POST',headers:{'content-type':'application/json','x-otya-guest-receipt-token':credential},body:JSON.stringify({token,reference:input.receiptReference})}),{...f.env,GUEST_RECEIPT_SERVICE_TOKEN:secret},now);
 const url='https://opoint.internal/internal/customer/guest-receipt';assert.equal((await call(url,'wrong'.repeat(10))).status,404);assert.equal((await call('https://untrusted.invalid/internal/customer/guest-receipt',secret)).status,404);assert.equal((await call(url,secret)).status,200);
 }finally{f.sqlite.close()}
});
