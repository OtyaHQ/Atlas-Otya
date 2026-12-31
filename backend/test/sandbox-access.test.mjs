import test from "node:test";
import assert from "node:assert/strict";
import {verifySandboxAccess} from "../src/sandbox-access.mjs";
import staging from "../src/staging-entrypoint.mjs";
import {openRehearsalDatabase} from "../portable/sqlite-d1.mjs";
import {bootstrapRehearsal} from "../portable/bootstrap.mjs";

const env={ATLAS_SANDBOX_ACCESS_ISSUER:"https://synthetic-test.cloudflareaccess.com",ATLAS_SANDBOX_ACCESS_AUD:"a".repeat(64),ATLAS_SANDBOX_ACCESS_EMAIL:"tester@example.test"};
const key=await crypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},true,["sign","verify"]);
const pub={...await crypto.subtle.exportKey("jwk",key.publicKey),kid:"test-kid",alg:"RS256",use:"sig"};
const now=Math.floor(Date.now()/1000);
const claim={iss:env.ATLAS_SANDBOX_ACCESS_ISSUER,aud:[env.ATLAS_SANDBOX_ACCESS_AUD],type:"app",sub:"synthetic-approved-owner",email:"tester@example.test",iat:now-10,nbf:now-10,exp:now+300};
const b64=v=>Buffer.from(v).toString("base64url");
async function token(changes={},header={alg:"RS256",kid:"test-kid"}){
 const signing=b64(JSON.stringify(header))+"."+b64(JSON.stringify({...claim,...changes}));
 const sig=await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key.privateKey,new TextEncoder().encode(signing));
 return signing+"."+b64(sig);
}
const fetchKeys=async url=>{assert.equal(url,"https://synthetic-test.cloudflareaccess.com/cdn-cgi/access/certs");return Response.json({keys:[pub]});};
test("Access assertion requires signature, pinned issuer, audience, authorized email and live validity",async()=>{
 assert.equal(await verifySandboxAccess(await token(),env,fetchKeys,now),true);
 for(const invalid of [{email:"other@example.test"},{aud:["b".repeat(64)]},{iss:"https://other.cloudflareaccess.com"},{type:"service"},{exp:now},{nbf:now+1},{iat:now+120}])assert.equal(await verifySandboxAccess(await token(invalid),env,fetchKeys,now),false);
 assert.equal(await verifySandboxAccess(await token({},{alg:"none",kid:"test-kid"}),env,fetchKeys,now),false);
 const valid=await token();assert.equal(await verifySandboxAccess(valid.slice(0,-10)+"AAAAAAAAAA",env,fetchKeys,now),false);
 assert.equal(await verifySandboxAccess(valid,{...env,ATLAS_SANDBOX_ACCESS_ISSUER:"https://untrusted.invalid"},fetchKeys,now),false);
});
test("approved Access maps only to the fictional Atlas owner, no production OID call",async()=>{
 const db=openRehearsalDatabase();bootstrapRehearsal(db.sqlite);
 db.sqlite.exec("INSERT INTO companies(id,slug,display_name) VALUES ('synthetic-company','otya-sandbox','Otya Sandbox'); INSERT INTO branches(id,company_id,branch_code,name) VALUES ('sb-main','synthetic-company','MAIN','Sandbox'); INSERT INTO staff_memberships(id,company_id,branch_id,identity_subject,display_name,email,role_key,status) VALUES ('sb-owner','synthetic-company','sb-main','synthetic-owner','Sandbox Owner','owner@local.invalid','OWNER','ACTIVE');");
 const settings={...env,ENVIRONMENT:"staging",PAYMENT_EXECUTION_ENABLED:"false",PROVIDER_EXECUTION_ENABLED:"false",AI_ENABLED:"false",PHONE_VERIFICATION_ENABLED:"false",ACCOUNT_EVENT_EMAIL_ENABLED:"false",OID_STAGING_ACCESS_TOKEN:"x".repeat(32),OID:{fetch(){throw Error("OID must not be invoked")}},DB:db.DB,STAGING_OPERATIONS_REHEARSAL_ENABLED:"true",STAGING_REHEARSAL_COMPANY_ID:"synthetic-company",ATLAS_SANDBOX_ACCESS_ENABLED:"true"};
 const original=globalThis.fetch;globalThis.fetch=fetchKeys;
 try{
  const call=async (value,settings0=settings)=>staging.fetch(new Request("https://stage/v1/me",{headers:{authorization:"Bearer "+value}}),settings0);
  const valid=await call(await token());assert.equal(valid.status,200,await valid.clone().text());const data=(await valid.json()).data;assert.equal(data.userId,"synthetic-owner");assert.equal(data.memberships[0].company_slug,"otya-sandbox");
  assert.equal((await call(await token({email:"wrong@example.test"}))).status,401);
  assert.equal((await call(await token(),{...settings,ENVIRONMENT:"production"})).status,503);
  assert.equal((await call(await token(),{...settings,STAGING_OPERATIONS_REHEARSAL_ENABLED:"false"})).status,503);
 }finally{globalThis.fetch=original;db.close();}
});

test("native OID staging gate maps only the verified synthetic owner and refuses concurrent Access mode",async()=>{
 const db=openRehearsalDatabase();bootstrapRehearsal(db.sqlite);
 db.sqlite.exec("INSERT INTO companies(id,slug,display_name) VALUES ('synthetic-company','otya-sandbox','Otya Sandbox'); INSERT INTO branches(id,company_id,branch_code,name) VALUES ('sb-main','synthetic-company','MAIN','Sandbox'); INSERT INTO staff_memberships(id,company_id,branch_id,identity_subject,display_name,email,role_key,status) VALUES ('sb-owner','synthetic-company','sb-main','synthetic-owner','Sandbox Owner','owner@local.invalid','OWNER','ACTIVE');");
 let claims={ok:true,user_id:"synthetic-owner",email:"owner@example.test",email_verified:true};
 const settings={ENVIRONMENT:"staging",PAYMENT_EXECUTION_ENABLED:"false",PROVIDER_EXECUTION_ENABLED:"false",AI_ENABLED:"false",PHONE_VERIFICATION_ENABLED:"false",ACCOUNT_EVENT_EMAIL_ENABLED:"false",OID_STAGING_ACCESS_TOKEN:"x".repeat(32),OID_STAGING_DASHBOARD_TOKEN:"z".repeat(64),OID:{async fetch(req){assert.equal(req.headers.get("x-oid-staging-dashboard-token"),"z".repeat(64));assert.equal(req.headers.get("x-oid-staging-token"),null);return Response.json(claims);}},DB:db.DB,STAGING_OPERATIONS_REHEARSAL_ENABLED:"true",STAGING_REHEARSAL_COMPANY_ID:"synthetic-company",ATLAS_SANDBOX_ACCESS_ENABLED:"false",ATLAS_SANDBOX_OID_ENABLED:"true"};
 try {
  const call=(overrides={})=>staging.fetch(new Request("https://stage/v1/me",{headers:{authorization:"Bearer synthetic-token"}}),{...settings,...overrides});
  const result=await call();assert.equal(result.status,200,await result.clone().text());
  const data=(await result.json()).data;assert.equal(data.userId,"synthetic-owner");assert.equal(data.email,"owner@local.invalid");
  assert.equal((await call({ATLAS_SANDBOX_ACCESS_ENABLED:"true"})).status,503);
  assert.equal((await call({OID_STAGING_DASHBOARD_TOKEN:settings.OID_STAGING_ACCESS_TOKEN})).status,503);
  claims={...claims,user_id:"oid-fixture-2"};assert.equal((await call()).status,401);
  claims={...claims,user_id:"synthetic-owner",email_verified:false};assert.equal((await call()).status,401);
 }finally{db.close();}
});
