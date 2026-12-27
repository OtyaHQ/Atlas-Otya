import test from "node:test";
import assert from "node:assert/strict";
import { projectPurchaseLookup, normalizePurchaseReference } from "../src/purchase-lookup.mjs";

const base = {receipt_number:"OTY-123",status:"COMPLETED",currency:"UGX",total_amount:3000,subtotal_amount:3000,discount_amount:0,tax_amount:0,
  completed_at:"2026-12-24",branch_name:"Main",customer_linked:0,receipt_status:null,journal_posted:1,cash_journal_matches:1,
  lines:JSON.stringify([{sku:"CABLE",name:"Cable",quantity:2,unitPrice:1500,total:3000,unit_cost_amount:1000}])};
const payment={provider:"CASH",status:"SUCCEEDED",amount:3000,allocated:3000,matches:1,reversal:0};
const record=(p=payment,overrides={})=>projectPurchaseLookup({...base,payments:JSON.stringify(p?[p]:[]),...overrides});

test("cash posting and historical non-serialized product quantities without private cost",()=>{
 const result=record();
 assert.equal(result.paymentState,"CASH_RECORDED"); assert.equal(result.customerLinked,false);
 assert.deepEqual(result.items,[{sku:"CABLE",name:"Cable",quantity:2,unitPrice:1500,total:3000}]);
 assert.equal(result.receiptStatus,"NOT_ISSUED");
});
test("electronic provider status is not proof of independently verified receipt",()=>{
 assert.equal(record({...payment,provider:"QUICKTELLER"}).paymentState,"ELECTRONIC_REVIEW");
 assert.equal(record({...payment,provider:"MTN_MOMO"}).paymentState,"ELECTRONIC_REVIEW");
});
test("mismatched allocations, missing journal and incomplete records are held for review",()=>{
 for(const p of [null,{...payment,allocated:2999},{...payment,matches:0},{...payment,status:"UNKNOWN"}]) assert.equal(record(p).paymentState,"RECORD_REVIEW");
 assert.equal(record(payment,{journal_posted:0}).paymentState,"RECORD_REVIEW");
 assert.equal(record(payment,{lines:"[]"}).paymentState,"RECORD_REVIEW");
 assert.equal(record(payment,{status:"PENDING"}).paymentState,"NOT_CONFIRMED");
});
test("voids, refunds, reversals and pending reversal override success",()=>{
 for(const status of ["REFUNDED","PARTIALLY_REFUNDED","VOIDED"]) assert.equal(record(payment,{status}).paymentState,"REVERSAL_REVIEW");
 assert.equal(record({...payment,reversal:1}).paymentState,"REVERSAL_REVIEW");
 assert.equal(record(payment,{receipt_status:"VOIDED"}).paymentState,"REVERSAL_REVIEW");
});
test("exact bounded references without special query syntax",()=>{
 assert.equal(normalizePurchaseReference(" OTY-123 "), "OTY-123");
 for(const value of ["","A B","%","' OR 1=1","a".repeat(81),null]) assert.equal(normalizePurchaseReference(value),null);
});


test("only coherent issued cash receipts can be printed",()=>{
 const issued={receipt_status:"ISSUED",receipt_matches:1,receipt_snapshot:JSON.stringify(snapshot)};
 assert.equal(record(payment,issued).cashReceiptPrintable,true);
 for(const override of [{receipt_matches:0},{receipt_status:"VOIDED"},{receipt_status:null},
    {tax_amount:100},{subtotal_amount:4000},{lines:JSON.stringify([{sku:"C",name:"Cable",quantity:2,unitPrice:1500,total:2999}])}])
   assert.equal(record(payment,{...issued,...override}).cashReceiptPrintable,false);
 assert.equal(record({...payment,provider:"QUICKTELLER"},issued).cashReceiptPrintable,false);
 assert.equal(record({...payment,reversal:1},issued).cashReceiptPrintable,false);
});

const snapshot={version:2,receiptNumber:"OTY-123",currency:"UGX",paymentMethod:"CASH",
 subtotalAmount:3000,discountAmount:0,taxAmount:0,totalAmount:3000,
 identity:{branchName:"Main",staffName:"Sample Staff",customerLinked:false,customerName:null,tenderedAmount:null,changeAmount:null},
 items:[{sku:"CABLE",name:"Cable",quantity:2,unitPrice:1500,total:3000}]};
test("missing, malformed, older and altered snapshots stop receipt printing but do not rewrite payment status",()=>{
 for(const value of [null,"{",JSON.stringify({...snapshot,version:1}),
  ...[{receiptNumber:"WRONG"},{currency:"USD"},{paymentMethod:"MTN_MOMO"},{taxAmount:1},
  {items:[{...snapshot.items[0],sku:"OTHER"}]},{items:[{...snapshot.items[0],name:"Other"}]},
  {items:[{...snapshot.items[0],quantity:1}]},{items:[{...snapshot.items[0],unitPrice:1400}]},
  {items:[{...snapshot.items[0],total:2999}]},{items:[]},
  {identity:{...snapshot.identity,customerName:"Unlinked"}},
  {identity:{...snapshot.identity,staffName:""}},
  {identity:{...snapshot.identity,tenderedAmount:5000,changeAmount:1000}}].map(x=>JSON.stringify({...snapshot,...x}))]){
   const result=record(payment,{receipt_status:"ISSUED",receipt_matches:1,receipt_snapshot:value});
   assert.equal(result.cashReceiptPrintable,false);
   assert.equal(result.receiptDetails,null);
   assert.equal(result.paymentState,"CASH_RECORDED");
 }
});
test("snapshot comparison is order independent and checks repeated item multiplicity",()=>{
 const a={sku:"A",name:"Item A",quantity:1,unitPrice:1000,total:1000};
 const b={sku:"B",name:"Item B",quantity:1,unitPrice:1000,total:1000};
 const overrides={receipt_status:"ISSUED",receipt_matches:1,lines:JSON.stringify([a,b,a])};
 assert.equal(record(payment,{...overrides,receipt_snapshot:JSON.stringify({...snapshot,items:[b,a,a]})}).cashReceiptPrintable,true);
 assert.equal(record(payment,{...overrides,receipt_snapshot:JSON.stringify({...snapshot,items:[b,a,b]})}).cashReceiptPrintable,false);
});

test("cash status requires the matching branch drawer debit and revenue credit, not merely a posted journal",()=>{
 const issued={receipt_status:"ISSUED",receipt_matches:1,receipt_snapshot:JSON.stringify(snapshot)};
 const result=record(payment,{...issued,cash_journal_matches:0});
 assert.equal(result.paymentState,"RECORD_REVIEW");
 assert.equal(result.cashReceiptPrintable,false);
 assert.equal(result.receiptDetails,null);
 assert.equal(record({...payment,provider:"QUICKTELLER"},{cash_journal_matches:0}).paymentState,"ELECTRONIC_REVIEW");
});
