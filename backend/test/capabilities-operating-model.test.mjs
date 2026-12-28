import test from "node:test";
import assert from "node:assert/strict";
import { atlasCapabilities } from "../src/capabilities.mjs";
test("merchant retail collection and external agency execution are distinct",()=>{
  const c=atlasCapabilities({PAYMENT_EXECUTION_ENABLED:"true",PROVIDER_EXECUTION_ENABLED:"true",AI_ENABLED:"true"},"synthetic");
  assert.equal(c.displayName,"Atlas");assert.equal(c.product,"Opoint");
  assert.equal(c.retailCollectionMode,"MERCHANT_ONLY");
  assert.equal(c.agencyExecutionMode,"EXTERNAL_CHANNELS_ONLY");
  assert.equal(c.billExecutionMode,"EXTERNAL_CHANNELS_ONLY");
  for(const k of ["paymentsEnabled","providerExecutionEnabled","agencyOperationsEnabled","agencyRecordingEnabled","billPaymentsEnabled","walletEnabled","aiAssistantEnabled"])assert.equal(c[k],false,k);
  assert.equal(c.agencyRecordReadEnabled,true);
  assert.equal(c.salesPostingEnabled,true);assert.equal(c.aiService,"O");
});
test("phone verification remains separately controlled",()=>{
  assert.equal(atlasCapabilities({PHONE_VERIFICATION_ENABLED:"true"}).phoneVerificationEnabled,true);
  assert.equal(atlasCapabilities({}).phoneVerificationEnabled,false);
});


test('external agency recording is independently gated and cannot enable provider execution',()=>{
  const c=atlasCapabilities({AGENCY_RECORDING_ENABLED:'true',PROVIDER_EXECUTION_ENABLED:'true'});
  assert.equal(c.agencyRecordingEnabled,true);assert.equal(c.agencyOperationsEnabled,false);assert.equal(c.providerExecutionEnabled,false);assert.equal(c.paymentsEnabled,false);
});
