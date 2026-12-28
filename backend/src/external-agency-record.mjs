import { readJsonObject } from "./http-input.mjs";

const SCOPE = "AGENCY_EXTERNAL_RECORD";
const PROVIDERS = new Set(["MTN_MOMO","AIRTEL_MONEY"]);
const OPERATIONS = new Set(["CASH_IN","CASH_OUT"]);
const ROLES = new Set(["OWNER","ADMIN","MANAGER","AGENT"]);
const ID = /^[A-Za-z0-9._:-]{1,80}$/;
const KEY = /^[A-Za-z0-9._:-]{8,80}$/;
const REF = /^[A-Za-z0-9._:-]{6,80}$/;
const FIELDS = new Set(["providerCode","operationType","providerOutletAccountId","cashSessionId","providerReference","amount","cashExchanged"]);
const reply = (body,status,requestId) => Response.json({...body,requestId},{status,headers:{"cache-control":"private, no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
async function hash(value) {return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(value)))),n=>n.toString(16).padStart(2,"0")).join("");}
export function normalizeExternalAgencyRecord(value) {
  if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).length!==FIELDS.size||Object.keys(value).some(k=>!FIELDS.has(k)))return null;
  const {providerCode,operationType,providerOutletAccountId,cashSessionId,providerReference,amount,cashExchanged}=value;
  if(!PROVIDERS.has(providerCode)||!OPERATIONS.has(operationType)||typeof providerOutletAccountId!=="string"||!ID.test(providerOutletAccountId)||typeof cashSessionId!=="string"||!ID.test(cashSessionId)||typeof providerReference!=="string"||!REF.test(providerReference)||/^(?:0[0-9]{9}|256[0-9]{9}|[0-9]{9})$/.test(providerReference)||!Number.isSafeInteger(amount)||amount<1||amount>1000000000000||cashExchanged!==true)return null;
  return {providerCode,operationType,providerOutletAccountId,cashSessionId,providerReference,amount,cashExchanged};
}
async function replay(db,companyId,key,fingerprint,requestId) {
  const previous=await db.prepare("SELECT request_fingerprint,response_body_json FROM idempotency_records WHERE company_id=?1 AND operation_scope=?2 AND idempotency_key=?3 LIMIT 1").bind(companyId,SCOPE,key).first();
  if(!previous)return null;
  if(previous.request_fingerprint!==fingerprint)return reply({error:"idempotency_key_payload_conflict"},409,requestId);
  try{return reply({...JSON.parse(previous.response_body_json),idempotentReplay:true},201,requestId);}catch{return reply({error:"idempotency_record_corrupt"},500,requestId);}
}
export async function handleExternalAgencyRecord(request,env,identity,membership,context) {
  if(request.method!=="POST"||new URL(request.url).pathname!=="/v1/agency/operations")return null;
  const {companyId,scopedBranchId,requestId}=context;
  if(env.AGENCY_RECORDING_ENABLED!=="true")return reply({error:"agency_recording_not_enabled"},503,requestId);
  if(!scopedBranchId)return reply({error:"active_branch_required"},400,requestId);
  if(!ROLES.has(membership.role_key))return reply({error:"forbidden"},403,requestId);
  const area=await context.requireArea("MOBILE_MONEY");
  if(area?.response)return area.response;
  if(area?.ok!==true)return reply({error:"work_area_assignment_required"},403,requestId);
  const key=request.headers.get("idempotency-key");
  if(!key||!KEY.test(key))return reply({error:"idempotency_key_required"},400,requestId);
  const parsed=await readJsonObject(request,2048);
  if(parsed.error)return reply({error:parsed.error},parsed.status,requestId);
  const input=normalizeExternalAgencyRecord(parsed.value);
  if(!input)return reply({error:"invalid_agency_record"},400,requestId);
  // Scope the retry key to the authenticated operator and branch. The DB
  // uniquely fences duplicate provider references independently of retries.
  const scopedKey=await hash([companyId,scopedBranchId,identity.userId,key]);
  const fingerprint=await hash(input);
  const prior=await replay(env.DB,companyId,scopedKey,fingerprint,requestId);
  if(prior)return prior;
  const id=crypto.randomUUID(),intentId=crypto.randomUUID();
  const body={data:{id,paymentIntentId:intentId,providerCode:input.providerCode,operationType:input.operationType,amount:input.amount,currency:"UGX",status:"UNKNOWN",recordingMode:"MANUAL_UNVERIFIED",providerConfirmed:false,providerRequestSent:false,ledgerPosted:false}};
  try{
    // These are records of physical cash already exchanged externally, not
    // payment requests. The existing DB guard enforces active operator, outlet,
    // approved grant, matching provider/branch, open owned drawer and cash limit.
    // Its trigger updates expected physical drawer cash, never settled float.
    await env.DB.batch([
      env.DB.prepare("INSERT INTO payment_intents (id,company_id,branch_id,source_type,source_id,operation_type,provider_code,provider_reference,status,amount,currency,idempotency_key,actor_id) VALUES (?1,?2,?3,'AGENCY_OPERATION',?4,?5,?6,?7,'UNKNOWN',?8,'UGX',?9,?10)").bind(intentId,companyId,scopedBranchId,id,input.operationType,input.providerCode,input.providerReference,input.amount,"AGENCY_EXTERNAL:"+scopedKey,identity.userId),
      env.DB.prepare("INSERT INTO agency_operations (id,company_id,branch_id,payment_intent_id,operation_type,provider_code,provider_reference,amount,recording_mode,status,idempotency_key,actor_id,cash_session_id,provider_outlet_account_id) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,'MANUAL_UNVERIFIED','UNKNOWN',?9,?10,?11,?12)").bind(id,companyId,scopedBranchId,intentId,input.operationType,input.providerCode,input.providerReference,input.amount,scopedKey,identity.userId,input.cashSessionId,input.providerOutletAccountId),
      env.DB.prepare("INSERT INTO audit_events (id,company_id,actor_id,action,entity_type,entity_id,reason,request_id,after_state_json) VALUES (?1,?2,?3,'AGENCY_EXTERNAL_RECORDED','AGENCY_OPERATION',?4,'Staff reported physical cash already exchanged; provider reconciliation pending',?5,?6)").bind(crypto.randomUUID(),companyId,identity.userId,id,requestId,JSON.stringify(body.data)),
      env.DB.prepare("INSERT INTO idempotency_records (id,company_id,operation_scope,idempotency_key,request_fingerprint,response_status,response_body_json,resource_type,resource_id) VALUES (?1,?2,?3,?4,?5,201,?6,'AGENCY_OPERATION',?7)").bind(crypto.randomUUID(),companyId,SCOPE,scopedKey,fingerprint,JSON.stringify(body),id)
    ]);
    return reply(body,201,requestId);
  }catch(error){
    const existing=await replay(env.DB,companyId,scopedKey,fingerprint,requestId);
    if(existing)return existing;
    const message=String(error?.message||"");
    if(message.includes("AGENCY_OPERATION_REQUIRES_ACTIVE_APPROVED_OPERATOR"))return reply({error:"active_approved_operator_required"},403,requestId);
    if(message.includes("AGENCY_CASH_OUT_EXCEEDS_CASH_SESSION_BALANCE"))return reply({error:"agency_cash_out_exceeds_recorded_drawer"},409,requestId);
    if(message.includes("UNIQUE constraint failed"))return reply({error:"agency_record_conflict"},409,requestId);
    // No provider references, body, SQL or raw errors in logs/responses.
    return reply({error:"agency_record_failed"},500,requestId);
  }
}
