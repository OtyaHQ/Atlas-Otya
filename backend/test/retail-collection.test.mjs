import test from "node:test";
import assert from "node:assert/strict";
import { normalizeRetailQuoteRequest, createRetailQuote, assessFullRetailCollection, reconcileRetailCollectionEvidence, projectCashSaleReceipt, projectRetailSaleHistory } from "../src/retail-collection.mjs";

const items=[{productId:"charger",quantity:2}];
const product={id:"charger",sku:"CHARGER-1",name:"Charger",status:"ACTIVE",currency:"UGX",selling_amount:25000,cost_amount:12000,track_stock:1};
test("quotes are derived only from server catalogue and cannot post a purchase or disclose cost",()=>{
  const quote=createRetailQuote(items,[product],new Map([["charger",2]])).value;
  assert.equal(quote.totalAmount,50000);
  assert.equal(quote.status,"QUOTE_ONLY");
  assert.equal(quote.paymentInitiated,false);
  assert.equal(quote.stockReserved,false);
  assert.equal(quote.lines[0].lineTotalAmount,50000);
  assert.doesNotMatch(JSON.stringify(quote),/cost|12000/);
});
test("reject caller pricing, duplicate lines, invalid quantity and insufficient stock",()=>{
  for(const body of [{items,amount:1},{items:[{...items[0],unitPrice:1}]},{items:[...items,...items]},{items:[{productId:"charger",quantity:0}]}])
    assert.ok(normalizeRetailQuoteRequest(body).error);
  assert.equal(createRetailQuote(items,[product],new Map([["charger",1]])).error,"insufficient_stock");
  assert.equal(createRetailQuote(items,[{...product,status:"ARCHIVED"}],new Map()).error,"active_products_required");
});
const sale={id:"sale-1",company_id:"co-1",branch_id:"br-1",status:"PENDING",currency:"UGX",total_amount:50000};
const intent={company_id:"co-1",branch_id:"br-1",source_id:"sale-1",source_type:"SALE",operation_type:"COLLECTION",provider_code:"QUICKTELLER",status:"PENDING",currency:"UGX",amount:50000,external_reference:"merchant-order-1"};
const profile={environment:"sandbox",merchantCode:"test-merchant"};
const evidence={state:"APPROVED_EVIDENCE",merchantCurrencyVerified:true,companyId:"co-1",branchId:"br-1",source:"MERCHANT_STATEMENT",reversalPending:false,environment:"sandbox",merchantCode:"test-merchant",currency:"UGX",reference:"merchant-order-1",providerReference:"provider-1",amountUGX:50000};
test("only exact, independently scoped full retail collection is eligible, never posted by this contract",()=>{
  assert.deepEqual(assessFullRetailCollection({sale,intent,profile,evidence}),{state:"ELIGIBLE_FOR_ATOMIC_POSTING",amountUGX:50000});
  for(const changes of [{amountUGX:49999},{amountUGX:50001},{merchantCurrencyVerified:false},{currency:"USD"},{merchantCode:"other"},{environment:"production"},{reference:"other"},{state:"UNKNOWN"},{providerReference:""}])
    assert.equal(assessFullRetailCollection({sale,intent,profile,evidence:{...evidence,...changes}}).state,"REVIEW_REQUIRED");
  for(const changes of [{operation_type:"CASH_IN"},{source_type:"AGENCY_OPERATION"},{source_id:"other"},{company_id:"other"},{branch_id:"other"},{status:"SUCCEEDED"},{amount:1}])
    assert.equal(assessFullRetailCollection({sale,intent:{...intent,...changes},profile,evidence}).state,"REVIEW_REQUIRED");
  assert.equal(assessFullRetailCollection({sale:{...sale,status:"COMPLETED"},intent,profile,evidence}).state,"REVIEW_REQUIRED");
});

test("old and new receipts cannot disclose wholesale cost; authorized finance history retains it",()=>{
  const old={id:"sale-1",receiptNumber:"OTY-1",totalAmount:50000,costAmount:12000,unitCost:5000,secret:"internal"};
  assert.deepEqual(projectCashSaleReceipt(old),{id:"sale-1",receiptNumber:"OTY-1",totalAmount:50000});
  for(const role of ["CASHIER","ATTENDANT","AGENT",undefined]) assert.equal(projectRetailSaleHistory({id:"sale-1",cost_amount:12000},role).cost_amount,null);
  assert.equal(projectRetailSaleHistory({id:"sale-1",cost_amount:12000},"OWNER").cost_amount,12000);
});

import { handleRetailWriteRoutes } from "../src/retail-operations.mjs";
test("staff quote route is work-area and branch-scoped and never makes a database write", async ()=>{
  const calls=[];
  const db={prepare(sql){
    assert.match(sql,/^SELECT /);
    return {bind(...args){
      calls.push({sql,args});
      return {all:async()=>({results:sql.includes("FROM products")?[product]:[{product_id:"charger",quantity_on_hand:2}]}),first:async()=>({id:"loc-1"})};
    }};
  }};
  const request=()=>new Request("https://atlas.invalid/v1/retail/collection-quote",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({items})});
  const context={companyId:"co-1",scopedBranchId:"br-1",privileged:true,requireArea:async()=>({ok:true}),requestId:"fixture"};
  const denied=await handleRetailWriteRoutes(request(),{DB:db},{userId:"staff"},{role_key:"AGENT"},context);
  assert.equal(denied.status,403);
  assert.equal(calls.length,0);
  const response=await handleRetailWriteRoutes(request(),{DB:db},{userId:"staff"},{role_key:"OWNER"},context);
  assert.equal(response.status,200);
  assert.equal((await response.json()).data.totalAmount,50000);
  assert.deepEqual(calls[1].args,["co-1","br-1"]);
  assert.deepEqual(calls[2].args,["co-1","loc-1","charger"]);
});

test("provider inquiry needs independent merchant and branch evidence; screenshots and replays are not posting authority",()=>{
 const inquiry={state:"APPROVED_EVIDENCE",environment:"sandbox",reference:"merchant-order-1",providerReference:"provider-1",amountUGX:50000};
 const confirmation={source:"MERCHANT_STATEMENT",status:"SUCCEEDED",reversalPending:false,companyId:"co-1",branchId:"br-1",environment:"sandbox",merchantCode:"test-merchant",currency:"UGX",reference:"merchant-order-1",providerReference:"provider-1",amountUGX:50000};
 const result=reconcileRetailCollectionEvidence({inquiry,confirmation,sale,profile});
 assert.equal(assessFullRetailCollection({sale,intent,profile,evidence:result}).state,"ELIGIBLE_FOR_ATOMIC_POSTING");
 for(const patch of [{source:"CUSTOMER_SCREENSHOT"},{source:"STAFF_SMS"},{branchId:"other"},{companyId:"other"},{reversalPending:true},{providerReference:"other"},{amountUGX:50001},{status:"PENDING"}]){
  const rejected=reconcileRetailCollectionEvidence({inquiry,confirmation:{...confirmation,...patch},sale,profile});
  assert.equal(rejected.state,"REVIEW_REQUIRED");
 }
 assert.equal(assessFullRetailCollection({sale,intent,profile,evidence:inquiry}).state,"REVIEW_REQUIRED");
});

test("serialized catalogue quote cannot promise more registered units than available",()=>{
 assert.equal(createRetailQuote(items,[{...product,serial_required:1,serial_available:1}],new Map([["charger",3]])).error,"insufficient_registered_serial_stock");
 const quote=createRetailQuote(items,[{...product,serial_required:1,serial_available:2}],new Map([["charger",3]])).value;
 assert.equal(quote.lines[0].serialSelectionRequired,true);assert.equal(quote.stockReserved,false);
});
