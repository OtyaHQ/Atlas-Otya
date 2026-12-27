import test from "node:test";
import assert from "node:assert/strict";
import {receiptIdentity,projectReceiptIdentity} from "../src/receipt-identity.mjs";
const base={branch_name:"Main",staff_name:"Sample Staff",employee_number:"S-001",
  registered_name:"Sample Company",registration_reference:"SAMPLE",registered_office:"Sample address",
  incorporation_status:"REGISTERED",incorporation_verified:1,registration_reference_verified:1,ura_reference_hint:"PRIVATE-HINT",email:"private@invalid"};
test("verified company receipt snapshots include only business and staff/customer display fields",()=>{
 const a=receiptIdentity(base,"Sample Customer",true,3000,5000);
 assert.equal(a.sellerName,"Sample Company"); assert.equal(a.registrationReference,"SAMPLE");
 assert.equal(a.customerName,"Sample Customer"); assert.equal(a.staffName,"Sample Staff"); assert.equal(a.changeAmount,2000);
 assert.equal(JSON.stringify(a).includes("PRIVATE-HINT"),false);assert.equal(JSON.stringify(a).includes("private@"),false);
 const b=projectReceiptIdentity({version:2,totalAmount:3000,identity:{...a,secret:"hidden"}},3000,true);
 assert.equal(b.staffName,"Sample Staff");assert.equal(Object.hasOwn(b,"secret"),false);
});
test("unverified legal details and unlinked customer name are suppressed",()=>{
 const a=receiptIdentity({...base,incorporation_verified:0},"Not linked",false,3000,undefined);
 assert.equal(receiptIdentity({...base,registration_reference_verified:0},null,false,3000,null).registrationReference,null);
 assert.equal(a.sellerName,null);assert.equal(a.registrationReference,null);assert.equal(a.customerName,null);
 assert.equal(a.tenderedAmount,null); assert.equal(a.changeAmount,null);
 assert.equal(projectReceiptIdentity({version:1,identity:a},3000,false),null);
 assert.equal(projectReceiptIdentity({version:2,totalAmount:3000,identity:a},3000,true),null);
});

test("linked customer identity is mandatory and inconsistent change is rejected",()=>{
 assert.throws(()=>receiptIdentity(base,"  ",true,3000,5000),/receipt_identity_unavailable/);
 const identity=receiptIdentity(base,"Customer",true,3000,5000);
 assert.equal(projectReceiptIdentity({version:2,totalAmount:3000,identity:{...identity,changeAmount:1999}},3000,true),null);
});
