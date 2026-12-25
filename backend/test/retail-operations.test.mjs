import test from "node:test";
import assert from "node:assert/strict";
import { validateRetailSaleRequest, calculateCashDifference, normalizeHandoverRequest, normalizeSerial, normalizeTransferRequest, normalizeReturnRequest } from "../src/retail-operations.mjs";

test("retail sale accepts cash only and requires an active cash-session reference", () => {
  const accepted = validateRetailSaleRequest({
    paymentMethod: "CASH",
    cashSessionId: "cash-session-001",
    items: [{ productId: "product-001", quantity: 2 }],
  });
  assert.deepEqual(accepted, {
    value: {
      cashSessionId: "cash-session-001",
      items: [{ productId: "product-001", quantity: 2 }],
      customerId: null,
    },
  });
});

test("retail sale rejects external payment methods instead of pretending they succeeded", () => {
  for (const method of ["MTN_MOMO", "AIRTEL_MONEY", "QUICKTELLER", "INTERSWITCH", "CARD", ""]) {
    const result = validateRetailSaleRequest({
      paymentMethod: method,
      cashSessionId: "cash-session-001",
      items: [{ productId: "product-001", quantity: 1 }],
    });
    assert.equal(result.error, "payment_method_not_enabled", method);
    assert.equal(result.status, 422);
  }
});

test("retail sale requires one to forty unique product lines and positive integer quantities", () => {
  const base = { paymentMethod: "CASH", cashSessionId: "cash-session-001" };
  assert.equal(validateRetailSaleRequest({ ...base, items: [] }).error, "sale_requires_1_to_40_lines");
  assert.equal(validateRetailSaleRequest({ ...base, items: [{ productId: "p1", quantity: 1 }, { productId: "p1", quantity: 2 }] }).error, "invalid_sale_items");
  assert.equal(validateRetailSaleRequest({ ...base, items: [{ productId: "p1", quantity: 0 }] }).error, "invalid_sale_items");
  assert.equal(validateRetailSaleRequest({ ...base, items: [{ productId: "p1", quantity: 1.5 }] }).error, "invalid_sale_items");
  assert.equal(validateRetailSaleRequest({ ...base, items: [{ productId: "p1", quantity: 10001 }] }).error, "invalid_sale_items");
});

test("cash session difference is counted cash minus expected cash in whole UGX", () => {
  assert.deepEqual(calculateCashDifference(100000, 95000), { ok: true, difference: -5000 });
  assert.deepEqual(calculateCashDifference(100000, 105000), { ok: true, difference: 5000 });
  assert.deepEqual(calculateCashDifference(100000, 100000), { ok: true, difference: 0 });
  assert.equal(calculateCashDifference(100000.5, 100000).error, "cash_amounts_must_be_whole_ugx");
  assert.equal(calculateCashDifference(100000, -1).error, "cash_amounts_must_be_whole_ugx");
});

test("handover requires explicit physical acknowledgement and exact bounded integer SKU quantities",()=>{
 const input={receipt:"OTY-123",confirmPhysicalHandover:true,items:[{sku:"B",quantity:1},{sku:"A",quantity:2}]};
 assert.deepEqual(normalizeHandoverRequest(input),{receipt:"OTY-123",items:[{sku:"A",quantity:2},{sku:"B",quantity:1}]});
 for(const bad of [{...input,confirmPhysicalHandover:false},{...input,items:[{sku:"A",quantity:0}]},
  {...input,items:[{sku:"A",quantity:1.5}]},{...input,items:[{sku:"A",quantity:1},{sku:"A",quantity:1}]},
  {...input,items:[{sku:"A",quantity:1,serial:"unverified"}]},{...input,customerName:"untrusted"}]) assert.equal(normalizeHandoverRequest(bad),null);
});

test("serialized sale and pickup canonicalize identifiers and reject duplicates",()=>{
 assert.equal(normalizeSerial(" test-unit-1 "),"TEST-UNIT-1");
 assert.equal(normalizeSerial("bad serial"),null);
 const sale={paymentMethod:"CASH",cashSessionId:"session-001",items:[{productId:"p1",quantity:2,serials:["a-1","A-1"]}]};
 assert.equal(validateRetailSaleRequest(sale).error,"invalid_sale_serials");
 assert.equal(validateRetailSaleRequest({...sale,items:[{productId:"p1",quantity:2,serials:["a-1","b-1"]}]}).value.items[0].serials[0],"A-1");
 const pickup={receipt:"OTY-123",confirmPhysicalHandover:true,items:[{sku:"SKU-A",quantity:1,serials:["a-1"]},{sku:"SKU-B",quantity:1,serials:["A-1"]}]};
 assert.equal(normalizeHandoverRequest(pickup,true),null);
});

test("physical stock transfer and return intake reject unconfirmed or mismatched requests",()=>{
 const transfer={sourceLocationId:"from",destinationLocationId:"to",productId:"item",quantity:1,reason:"stock received",confirmPhysicalTransfer:true};
 assert.equal(normalizeTransferRequest(transfer).quantity,1);
 for(const change of [{confirmPhysicalTransfer:false},{destinationLocationId:"from"},{quantity:0},{quantity:1.5},{reason:"x"}])assert.equal(normalizeTransferRequest({...transfer,...change}),null);
 const returned={receipt:"OTY-123",reason:"DEFECTIVE",confirmPhysicalReturn:true,items:[{sku:"SKU-A",quantity:1,serials:["UNIT-01"]}]};
 assert.equal(normalizeReturnRequest(returned).reason,"DEFECTIVE");
 assert.equal(normalizeReturnRequest({...returned,refundIssued:true}),null);
 assert.equal(normalizeReturnRequest({...returned,confirmPhysicalReturn:false}),null);
});

test("retail IDs are exact and cannot be silently shortened or changed to walk-in", () => {
  const sale={paymentMethod:"CASH",cashSessionId:"session-001",items:[{productId:"p1",quantity:1}]};
  for(const bad of [{...sale,cashSessionId:"x".repeat(81)},{...sale,items:[{productId:"p1 ",quantity:1}]},{...sale,customerId:"x".repeat(81)},{...sale,customerId:0}])
    assert.equal(validateRetailSaleRequest(bad).status,400);
  assert.equal(validateRetailSaleRequest({...sale,customerId:null}).value.customerId,null);
  assert.equal(normalizeTransferRequest({sourceLocationId:"a".repeat(81),destinationLocationId:"b",productId:"p1",quantity:1,reason:"stock received",confirmPhysicalTransfer:true}),null);
});
