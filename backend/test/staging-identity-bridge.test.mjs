import test from "node:test";
import assert from "node:assert/strict";
import staging from "../src/staging-entrypoint.mjs";

const token = "synthetic-stage-token-not-a-real-secret-1234";
function setup() {
  const calls = [];
  const env = {
    ENVIRONMENT: "staging",
    PAYMENT_EXECUTION_ENABLED: "false",
    PROVIDER_EXECUTION_ENABLED: "false",
    AI_ENABLED: "false",
    PHONE_VERIFICATION_ENABLED: "false",
    ACCOUNT_EVENT_EMAIL_ENABLED: "false",
    OID_STAGING_ACCESS_TOKEN: token,
    OID: { async fetch(req) {
      calls.push(req);
      return Response.json({ error: "unauthorized" }, { status: 401 });
    } },
  };
  return { env, calls };
}

test("staging rejects writes and non-acceptance routes", async () => {
  const { env, calls } = setup();
  assert.equal((await staging.fetch(new Request("https://stage/v1/me", { method: "POST" }), env)).status, 405);
  assert.equal((await staging.fetch(new Request("https://stage/v1/products"), env)).status, 404);
  assert.equal(calls.length, 0);
});

test("staging fails closed on unsafe configuration", async () => {
  const { env, calls } = setup();
  for (const name of ["ENVIRONMENT", "PAYMENT_EXECUTION_ENABLED", "PROVIDER_EXECUTION_ENABLED", "AI_ENABLED", "PHONE_VERIFICATION_ENABLED", "ACCOUNT_EVENT_EMAIL_ENABLED", "OID_STAGING_ACCESS_TOKEN", "OID"]) {
    assert.equal((await staging.fetch(new Request("https://stage/v1/me"), { ...env, [name]: undefined })).status, 503);
  }
  assert.equal(calls.length, 0);
});

test("staging forwards bearer plus configured stage-only secret to OID", async () => {
  const { env, calls } = setup();
  const response = await staging.fetch(new Request("https://stage/v1/me", {
    headers: { authorization: "Bearer synthetic-user-token", "x-oid-staging-token": "malicious-override" },
  }), env);
  assert.equal(response.status, 401);
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0].url).pathname, "/auth/verify");
  assert.equal(calls[0].headers.get("authorization"), "Bearer synthetic-user-token");
  assert.equal(calls[0].headers.get("x-oid-staging-token"), token);
});

test("staging denies unauthenticated identity requests without contacting OID", async () => {
  const { env, calls } = setup();
  assert.equal((await staging.fetch(new Request("https://stage/v1/me"), env)).status, 401);
  assert.equal(calls.length, 0);
});

test("Quickteller staging receiver is disabled by default and cannot call identity", async () => {
  const { env, calls } = setup();
  const response = await staging.fetch(new Request("https://stage/v1/webhooks/quickteller", { method:"POST" }), env);
  assert.equal(response.status, 404);
  assert.equal(calls.length, 0);
});

import { openRehearsalDatabase } from "../portable/sqlite-d1.mjs";
import { bootstrapRehearsal } from "../portable/bootstrap.mjs";

function sandboxFixture() {
  const {env,calls}=setup();
  const db=openRehearsalDatabase();
  bootstrapRehearsal(db.sqlite);
  db.sqlite.exec(`
    INSERT INTO companies(id,slug,display_name) VALUES ('synthetic-company','otya-sandbox','Otya Sandbox');
    INSERT INTO branches(id,company_id,branch_code,name) VALUES ('sb-main','synthetic-company','MAIN','Sandbox Main');
    INSERT INTO staff_memberships(id,company_id,branch_id,identity_subject,display_name,email,role_key,status) VALUES ('sb-owner','synthetic-company','sb-main','synthetic-owner','Sandbox Owner','owner@local.invalid','OWNER','ACTIVE');
    UPDATE companies SET status='ACTIVE' WHERE id='synthetic-company';
  `);
  Object.assign(env,{DB:db.DB,STAGING_OPERATIONS_REHEARSAL_ENABLED:"true",STAGING_REHEARSAL_COMPANY_ID:"synthetic-company",
    OID:{async fetch(req) {
      calls.push(req);
      const auth=req.headers.get("authorization");
      if(auth==="Bearer synthetic-owner") return Response.json({ok:true,user_id:"synthetic-owner",email:"owner@local.invalid",email_verified:true});
      if(auth==="Bearer real-owner") return Response.json({ok:true,user_id:"production-owner",email:"owner@example.com",email_verified:true});
      return Response.json({error:"unauthorized"},{status:401});
    }}
  });
  const call=(path,method="GET",token="synthetic-owner",company="synthetic-company",body)=>staging.fetch(new Request("https://stage"+path,{method,headers:{"x-company-id":company,"x-branch-id":"sb-main",...(token?{authorization:"Bearer "+token}:{}),...(body?{"content-type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})}),env);
  return {db,env,calls,call};
}
test("sandbox permits authenticated reads and a synthetic product write through real Atlas runtime", async()=>{
  const {db,call,calls}=sandboxFixture();
  try{
    const cap=await call("/v1/capabilities");assert.equal(cap.status,200);
    const values=await cap.json();assert.equal(values.sandbox,true);assert.equal(values.paymentsEnabled,false);assert.equal(values.providerExecutionEnabled,false);
    const me=await call("/v1/me");assert.equal(me.status,200);assert.equal((await me.json()).data.memberships[0].company_id,"synthetic-company");
    const add=await call("/v1/products","POST","synthetic-owner","synthetic-company",{sku:"SANDBOX-CHARGER",name:"Test charger",costAmount:5000,sellingAmount:10000});
    assert.equal(add.status,201,await add.clone().text());
    const list=await call("/v1/products");assert.equal(list.status,200);assert.equal((await list.json()).data.length,1);
    assert.equal(calls.every(req=>req.headers.get("x-oid-staging-token")===token),true);
    assert.equal(db.sqlite.prepare("SELECT count(*) AS n FROM payment_intents").get().n,0);
  }finally{db.close()}
});
test("sandbox denies real identities, cross-company selectors, provider routes and setup writes", async()=>{
  const {db,env,call}=sandboxFixture();
  try{
    assert.equal((await call("/v1/products","GET","real-owner")).status,401);
    assert.equal((await call("/v1/products","GET","synthetic-owner","other")).status,403);
    assert.equal((await call("/v1/products?companyId=other")).status,403);
    assert.equal((await call("/v1/products?companyId=synthetic-company&companyId=synthetic-company")).status,403);
    assert.equal((await call("/v1/products","GET","")).status,401);
    for(const path of ["/v1/companies","/v1/agency/operations","/v1/account/phone/request","/v1/webhooks/quickteller","/v1/payment-intents"])assert.equal((await call(path,"POST")).status,404,path);
    env.STAGING_REHEARSAL_COMPANY_ID="synthetic-other";
    assert.equal((await call("/v1/me")).status,503);
    env.STAGING_REHEARSAL_COMPANY_ID="synthetic-company";
    env.PROVIDER_EXECUTION_ENABLED="true";
    assert.equal((await call("/v1/me")).status,503);
    assert.equal(db.sqlite.prepare("SELECT count(*) AS n FROM products").get().n,0);
  }finally{db.close()}
});
