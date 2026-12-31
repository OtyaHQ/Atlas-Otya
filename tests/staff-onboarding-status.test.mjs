import test from "node:test";
import assert from "node:assert/strict";
import { invitationStage, onboardingSummary } from "../app/workspace/onboarding-status.ts";
import { readFileSync } from "node:fs";
const now=Date.parse("2026-12-31T00:00:00Z");
const pending={status:"PENDING",delivery_status:"SENT",expires_at:"2027-01-01T00:00:00Z"};
test("provider acceptance is not confirmed inbox delivery",()=>{
  assert.equal(invitationStage(pending,now).stage,"awaiting");
  assert.match(invitationStage(pending,now).detail,/not confirmed/);
});
test("failed, unknown and expired pending records require review, not automatic reinvitation",()=>{
  for(const record of [{...pending,delivery_status:"FAILED"},{...pending,delivery_status:"PENDING"},{...pending,expires_at:new Date(now).toISOString()},{...pending,expires_at:"invalid"}]){
    assert.equal(invitationStage(record,now).stage,"attention");
  }
});
test("accepted and terminal invitations are not counted as awaiting",()=>{
  const rows=[pending,{...pending,status:"ACCEPTED"},{...pending,status:"REVOKED"},{...pending,status:"EXPIRED"},{...pending,delivery_status:"FAILED"},{...pending,status:"UNKNOWN"}];
  assert.deepEqual(onboardingSummary(rows,[{membership_status:"PENDING"},{membership_status:"ACTIVE"},{membership_status:"SUSPENDED"}],now),{awaiting:1,attention:2,review:1,active:1});
});
test("the canonical workspace reconciles failed invitation writes and suppresses duplicate in-flight submissions",()=>{
  const source=readFileSync(new URL("../app/workspace/workspace-client.tsx",import.meta.url),"utf8");
  assert.match(source,/invitationInFlight\.current = true/);
  assert.match(source,/catch \(reason\) \{\s*\/\/ A failed email[\s\S]*?await loadCompany\(companyId, role, membership\?\.company_status\)/);
  assert.match(source,/Review recent registrations before trying again/);
});

test("direct registration is awaiting linking, not a failed delivery",()=>{
  const record={...pending,id:"registration-v1-example",delivery_status:"PENDING"};
  assert.equal(invitationStage(record,now).label,"Awaiting account linking");
  assert.equal(invitationStage({...record,status:"ACCEPTED"},now).label,"Account linked");
  assert.equal(invitationStage({...record,expires_at:new Date(now).toISOString()},now).stage,"attention");
});
