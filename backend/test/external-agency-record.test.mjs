import test from "node:test";
import assert from "node:assert/strict";
import { openRehearsalDatabase } from "../portable/sqlite-d1.mjs";
import { bootstrapRehearsal } from "../portable/bootstrap.mjs";
import { handleExternalAgencyRecord,normalizeExternalAgencyRecord } from "../src/external-agency-record.mjs";
const base={providerCode:"AIRTEL_MONEY",operationType:"CASH_IN",providerOutletAccountId:"outlet",cashSessionId:"drawer-session",providerReference:"SYNTHETIC-REF-001",amount:1000,cashExchanged:true};
function fixture() {
 const db=openRehearsalDatabase();bootstrapRehearsal(db.sqlite);
 db.sqlite.exec(`
 INSERT INTO companies(id,slug,display_name) VALUES ('co','synthetic','Synthetic');
 INSERT INTO branches(id,company_id,branch_code,name) VALUES ('br','co','B1','Branch one'),('br2','co','B2','Branch two');
 INSERT INTO staff_memberships(id,company_id,branch_id,identity_subject,display_name,role_key,status) VALUES ('staff','co','br','operator','Synthetic agent','AGENT','ACTIVE');
 INSERT INTO departments(id,company_id,department_code,name) VALUES ('dep','co','OPS','Operations');
 INSERT INTO job_positions(id,company_id,department_id,position_code,title) VALUES ('pos','co','dep','AGENT','Agent');
 INSERT INTO employee_profiles(id,company_id,staff_membership_id,employee_number,employment_status,hire_date) VALUES ('emp','co','staff','EMP-001','ACTIVE','2020-01-01');
 INSERT INTO employee_assignments(id,company_id,employee_profile_id,branch_id,department_id,position_id,assignment_type,created_by) VALUES ('assignment','co','emp','br','dep','pos','PRIMARY','synthetic-owner');
 INSERT INTO staff_work_assignments(id,company_id,staff_membership_id,branch_id,work_area,duty_role,status,idempotency_key,request_fingerprint,reason,created_by) VALUES ('work','co','staff','br','MOBILE_MONEY','OPERATOR','ACTIVE','test-assignment','synthetic','Test assignment','synthetic-owner');
 INSERT INTO ledger_accounts(id,company_id,account_code,name,account_type,normal_balance) VALUES ('cash-ledger','co','1000','Agency cash','ASSET','DEBIT'),('float-ledger','co','1100','Agency float','ASSET','DEBIT'),('retail-ledger','co','1001','Retail cash','ASSET','DEBIT');
 INSERT INTO cash_accounts(id,company_id,branch_id,ledger_account_id,account_type,provider_code,account_code,display_name,work_area) VALUES ('drawer','co','br','cash-ledger','CASH_DRAWER',NULL,'AGENCY-CASH','Agency drawer','MOBILE_MONEY'),('float','co','br','float-ledger','PROVIDER_FLOAT','AIRTEL_MONEY','AGENCY-FLOAT','Agency float','MOBILE_MONEY'),('retail','co','br','retail-ledger','CASH_DRAWER',NULL,'RETAIL-CASH','Retail drawer','RETAIL');
 INSERT INTO cash_sessions(id,company_id,branch_id,cash_account_id,opened_by,opening_amount,expected_closing_amount,status) VALUES ('drawer-session','co','br','drawer','operator',5000,5000,'OPEN'),('retail-session','co','br','retail','operator',9000,9000,'OPEN');
 INSERT INTO provider_relationships(id,company_id,provider_code,legal_entity_name,corporate_agent_reference,onboarding_status) VALUES ('rel','co','AIRTEL_MONEY','Synthetic company','TEST-AGENT','ACTIVE');
 INSERT INTO provider_outlet_accounts(id,company_id,provider_relationship_id,scope_type,branch_id,outlet_account_reference,account_kind,display_name,status,cash_account_id) VALUES ('outlet','co','rel','OUTLET','br','TEST-OUTLET','AGENT_FLOAT','Synthetic float','ACTIVE','float');
 INSERT INTO provider_operator_profiles(id,company_id,provider_relationship_id,provider_outlet_account_id,employee_profile_id,provider_operator_reference,approval_status,training_status,approved_at,training_completed_at) VALUES ('profile','co','rel','outlet','emp','TEST-OPERATOR','APPROVED','COMPLETED','2020-01-01','2020-01-01');
 INSERT INTO employee_permission_grants(id,company_id,employee_profile_id,permission_key,scope_type,scope_id,status,granted_by,reason) VALUES ('grant','co','emp','MOBILE_MONEY:OPERATE','PROVIDER_ACCOUNT','outlet','ACTIVE','synthetic-owner','Test grant');
 `);
 return db;
}
const context={companyId:"co",scopedBranchId:"br",requestId:"synthetic",requireArea:async()=>({ok:true})};
const identity={userId:"operator"}, membership={role_key:"AGENT"};
function req(body=base,key="synthetic-record-001"){return new Request("https://atlas.invalid/v1/agency/operations",{method:"POST",headers:{"content-type":"application/json","idempotency-key":key},body:JSON.stringify(body)});}
const count=(db,table)=>db.sqlite.prepare("SELECT count(*) AS n FROM "+table).get().n;
const drawer=(db,id="drawer-session")=>db.sqlite.prepare("SELECT expected_closing_amount FROM cash_sessions WHERE id=?").get(id).expected_closing_amount;
const env=db=>({DB:db.DB,AGENCY_RECORDING_ENABLED:"true"});
test("records externally exchanged cash exactly once; no provider call, settled ledger, receipt or retail balance change",async()=>{const db=fixture();try{
 const r=await handleExternalAgencyRecord(req(),env(db),identity,membership,context);const body=await r.json();assert.equal(r.status,201,JSON.stringify(body));assert.equal(body.data.status,"UNKNOWN");assert.equal(body.data.providerRequestSent,false);assert.equal(body.data.ledgerPosted,false);assert.equal(drawer(db),6000);assert.equal(drawer(db,"retail-session"),9000);
 assert.equal(db.sqlite.prepare("SELECT status FROM payment_intents").get().status,"UNKNOWN");assert.equal(count(db,"agency_operations"),1);assert.equal(count(db,"journal_entries"),0);assert.equal(count(db,"commission_entries"),0);assert.equal(count(db,"issued_receipts"),0);assert.equal(count(db,"audit_events"),1);
 const retry=await handleExternalAgencyRecord(req(),env(db),identity,membership,context);const replay=await retry.json();assert.equal(retry.status,201);assert.equal(replay.idempotentReplay,true);assert.equal(replay.data.id,body.data.id);assert.equal(drawer(db),6000);
 assert.equal((await handleExternalAgencyRecord(req({...base,amount:2000}),env(db),identity,membership,context)).status,409);
 assert.equal((await handleExternalAgencyRecord(req(base,"synthetic-record-002"),env(db),identity,membership,context)).status,409);
 assert.equal(count(db,"agency_operations"),1);assert.equal(count(db,"payment_intents"),1);assert.deepEqual(db.sqlite.prepare("PRAGMA foreign_key_check").all(),[]);
 }finally{db.close();}});
test("cash-out reflects physical cash already exchanged, and refuses a negative drawer",async()=>{const db=fixture();try{
 const r=await handleExternalAgencyRecord(req({...base,operationType:"CASH_OUT",amount:2000}),env(db),identity,membership,context);assert.equal(r.status,201,await r.clone().text());assert.equal(drawer(db),3000);
 const bad=await handleExternalAgencyRecord(req({...base,operationType:"CASH_OUT",amount:4000,providerReference:"SYNTHETIC-REF-002"},"synthetic-record-002"),env(db),identity,membership,context);assert.equal(bad.status,409);assert.equal(drawer(db),3000);assert.equal(count(db,"payment_intents"),1);assert.equal(count(db,"journal_entries"),0);
 }finally{db.close();}});
test("inactive grant, wrong branch, retail drawer and audit failure roll back all writes",async()=>{for(const mode of ["grant","branch","drawer","audit"]){const db=fixture();try{
 if(mode==="grant")db.sqlite.exec("UPDATE employee_permission_grants SET status='REVOKED' WHERE id='grant'");
 if(mode==="audit")db.sqlite.exec("CREATE TRIGGER synthetic_audit_failure BEFORE INSERT ON audit_events BEGIN SELECT RAISE(ABORT,'synthetic'); END;");
 const input=mode==="drawer"?{...base,cashSessionId:"retail-session"}:base;const ctx=mode==="branch"?{...context,scopedBranchId:"br2"}:context;
 const r=await handleExternalAgencyRecord(req(input),env(db),identity,membership,ctx);assert.ok(r.status>=400,await r.clone().text());
 for(const table of ["agency_operations","payment_intents","idempotency_records","audit_events"])assert.equal(count(db,table),0,table);
 assert.equal(drawer(db),5000);assert.equal(drawer(db,"retail-session"),9000);
 }finally{db.close();}}});
test("flag, permission and strict evidence shape fail closed",async()=>{const db=fixture();try{
 for(const invalid of [{...base,cashExchanged:false},{...base,providerCode:"QUICKTELLER"},{...base,operationType:"BILL_PAYMENT"},{...base,providerReference:"0700000000"},{...base,status:"SUCCEEDED"},{...base,amount:-1}])assert.equal(normalizeExternalAgencyRecord(invalid),null);
 assert.equal((await handleExternalAgencyRecord(req(),{DB:db.DB},identity,membership,context)).status,503);
 assert.equal((await handleExternalAgencyRecord(req(),env(db),identity,{role_key:"AUDITOR"},context)).status,403);
 assert.equal((await handleExternalAgencyRecord(req(),env(db),identity,membership,{...context,requireArea:async()=>({ok:false})})).status,403);
 assert.equal(count(db,"agency_operations"),0);
 }finally{db.close();}});

import worker from "../src/index.mjs";
test("actual Atlas runtime enforces OID membership, company activation and branch scope before recording",async()=>{const db=fixture();try{
 const envWithOid={...env(db),OID:{fetch:async request=>request.headers.get("authorization")==="Bearer synthetic-agent"?Response.json({ok:true,user_id:"operator",email_verified:true}):new Response(null,{status:401})}};
 const call=(token,branch="br")=>worker.fetch(new Request("https://atlas.invalid/v1/agency/operations",{method:"POST",headers:{"content-type":"application/json","idempotency-key":"runtime-agency-001","x-company-id":"co","x-branch-id":branch,...(token?{authorization:"Bearer "+token}:{})},body:JSON.stringify(base)}),envWithOid);
 assert.equal((await call(null)).status,401);
 assert.equal((await call("synthetic-agent")).status,423);
 // Synthetic fixture models a company that has passed the governance gate.
 db.sqlite.exec("UPDATE companies SET status='ACTIVE' WHERE id='co'");
 assert.equal((await call("synthetic-agent","br2")).status,403);
 const success=await call("synthetic-agent");assert.equal(success.status,201,await success.clone().text());
 assert.equal(count(db,"agency_operations"),1);assert.equal(drawer(db),6000);
 }finally{db.close();}});
