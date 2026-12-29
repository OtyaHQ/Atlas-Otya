import test from "node:test";
import assert from "node:assert/strict";
import { customerReceiptDocument } from "../src/customer-receipt-document.mjs";
import { projectPurchaseLookup, PURCHASE_LOOKUP_SQL } from "../src/purchase-lookup.mjs";
import { DatabaseSync } from "node:sqlite";

const snapshot={version:1,receiptNumber:"OTY-FIXTURE",currency:"UGX",paymentMethod:"CASH",subtotalAmount:3000,discountAmount:0,taxAmount:0,totalAmount:3000,lines:[{name:"Cable",quantity:2,unitPriceAmount:1500,discountAmount:0,lineTotalAmount:3000,cost:500}],customerPhone:"private",actorId:"private"};
const line={sku:"C-1",name:"Cable",quantity:2,unitPrice:1500,total:3000};
const base={receipt_number:"OTY-FIXTURE",status:"COMPLETED",currency:"UGX",total_amount:3000,subtotal_amount:3000,discount_amount:0,tax_amount:0,receipt_status:"ISSUED",receipt_reference:"OTY-FIXTURE",receipt_currency:"UGX",receipt_total:3000,receipt_issued_at:"2026-12-29 12:30:00",completed_at:"2026-12-29 12:30:00",company_name:"Example Shop",branch_name:"Branch 1",journal_posted:1,customer_linked:0,receipt_snapshot:JSON.stringify(snapshot),lines:JSON.stringify([line]),payments:JSON.stringify([{provider:"CASH",status:"SUCCEEDED",amount:3000,allocated:3000,matches:1,reversal:0}])};
const project=(overrides={})=>projectPurchaseLookup({...base,...overrides}).customerReceipt;

test("anonymous customer can print the immutable issued receipt without staff or customer data",()=>{
 const result=project();assert.deepEqual(result,{reference:"OTY-FIXTURE",companyName:"Example Shop",branchName:"Branch 1",issuedAt:"2026-12-29 12:30:00",currency:"UGX",paymentMethod:"CASH",subtotal:3000,discount:0,tax:0,total:3000,items:[{name:"Cable",quantity:2,unitPrice:1500,discount:0,total:3000}]});
 assert.deepEqual(project({customer_linked:1}),result);
});
test("missing, reversed, ambiguous, cross-reference, mismatched records are not printable",()=>{
 for(const overrides of [{receipt_status:null},{receipt_status:"VOIDED"},{status:"REFUNDED"},{status:"PENDING"},{journal_posted:0},{receipt_reference:"OTHER"},{receipt_currency:"USD"},{receipt_total:2999},{receipt_issued_at:"unknown"},{receipt_snapshot:"null"},{receipt_snapshot:"{"},{lines:JSON.stringify([{...line,name:"Different product"}])},{receipt_snapshot:JSON.stringify({...snapshot,lines:[{...snapshot.lines[0],lineTotalAmount:2999}]})},{payments:JSON.stringify([{provider:"MTN_MOMO",status:"SUCCEEDED",amount:3000,allocated:3000,matches:1,reversal:0}])}]) assert.equal(project(overrides),null,JSON.stringify(overrides));
});
test("invalid numbers, unsafe arithmetic, oversized snapshots and control characters fail closed",()=>{
 for(const overrides of [{receipt_snapshot:"x".repeat(65537)},{receipt_snapshot:JSON.stringify({...snapshot,lines:[{...snapshot.lines[0],quantity:Number.MAX_SAFE_INTEGER}]})},{company_name:"bad\nname"},{receipt_snapshot:JSON.stringify({...snapshot,subtotalAmount:-1})}]) assert.equal(customerReceiptDocument({...base,...overrides},"CASH_RECORDED"),null);
});
test("real SQLite lookup isolates issuer and receipt by company and branch",()=>{
 const db=new DatabaseSync(":memory:");
 db.exec(`CREATE TABLE companies(id TEXT,display_name TEXT);CREATE TABLE branches(company_id TEXT,id TEXT,name TEXT);CREATE TABLE sales(company_id TEXT,id TEXT,branch_id TEXT,receipt_number TEXT,status TEXT,currency TEXT,total_amount INTEGER,completed_at TEXT,customer_id TEXT,subtotal_amount INTEGER,discount_amount INTEGER,tax_amount INTEGER);CREATE TABLE issued_receipts(company_id TEXT,branch_id TEXT,source_type TEXT,source_id TEXT,issue_status TEXT,receipt_number TEXT,currency TEXT,total_amount INTEGER,issued_at TEXT,receipt_snapshot_json TEXT);CREATE TABLE journal_entries(company_id TEXT,branch_id TEXT,source_type TEXT,source_id TEXT,status TEXT,currency TEXT);CREATE TABLE sale_lines(company_id TEXT,sale_id TEXT,sku_snapshot TEXT,name_snapshot TEXT,quantity INTEGER,unit_price_amount INTEGER,line_total_amount INTEGER);CREATE TABLE sale_payments(company_id TEXT,sale_id TEXT,payment_intent_id TEXT,allocated_amount INTEGER);CREATE TABLE payment_intents(company_id TEXT,id TEXT,provider_code TEXT,status TEXT,amount INTEGER,branch_id TEXT,source_type TEXT,source_id TEXT,operation_type TEXT,currency TEXT);CREATE TABLE payment_reversals(company_id TEXT,payment_intent_id TEXT,status TEXT);`);
 db.prepare("INSERT INTO companies VALUES (?,?)").run("co","Example Shop");db.exec("INSERT INTO branches VALUES ('co','branch','Branch 1'),('co','other','Other');INSERT INTO sales VALUES ('co','sale','branch','OTY-FIXTURE','COMPLETED','UGX',3000,'2026-12-29 12:30:00',NULL,3000,0,0);INSERT INTO journal_entries VALUES ('co','branch','RETAIL_SALE','sale','POSTED','UGX');INSERT INTO sale_lines VALUES ('co','sale','C-1','Cable',2,1500,3000);INSERT INTO sale_payments VALUES ('co','sale','payment',3000);INSERT INTO payment_intents VALUES ('co','payment','CASH','SUCCEEDED',3000,'branch','SALE','sale','COLLECTION','UGX');");
 db.prepare("INSERT INTO issued_receipts VALUES ('co','other','SALE','sale','ISSUED','OTY-FIXTURE','UGX',3000,'2026-12-29 12:30:00',?)").run(JSON.stringify(snapshot));
 const query=db.prepare(PURCHASE_LOOKUP_SQL);const args={"?1":"co","?2":"branch","?3":"OTY-FIXTURE"};
 assert.equal(projectPurchaseLookup(query.get(args)).customerReceipt,null);
 db.exec("UPDATE issued_receipts SET branch_id='branch'");assert.equal(projectPurchaseLookup(query.get(args)).customerReceipt.total,3000);
 assert.equal(query.get({...args,"?2":"other"}),undefined);assert.equal(query.get({...args,"?1":"another"}),undefined);db.close();
});
