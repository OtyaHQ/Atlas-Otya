// Draft capability boundary. Called only from a verified retail staff context
// after authoritative receipt issuance. No generic SMS, phone lookup, or account claim.
import { PURCHASE_LOOKUP_SQL, normalizePurchaseReference, projectPurchaseLookup } from './purchase-lookup.mjs';
import { readJsonObject } from './http-input.mjs';
const TTL=7*24*60*60;
const pattern=/^[A-Za-z0-9_-]{32}$/;
const idPattern=/^[A-Za-z0-9._:-]{1,128}$/;
const encoder=new TextEncoder();
async function digest(token){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(token))),v=>v.toString(16).padStart(2,'0')).join('');}
function newToken(){const bytes=crypto.getRandomValues(new Uint8Array(24));return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_');}
function utcNow(){return Math.floor(Date.now()/1000);}
function normalizePhone(value){if(typeof value!=='string'||value.length>32||!/^\+?[0-9 -]+$/.test(value))return null;const clean=value.replace(/[ -]/g,'');const normalized=/^07\d{8}$/.test(clean)?'+256'+clean.slice(1):/^2567\d{8}$/.test(clean)?'+'+clean:clean;return /^\+2567\d{8}$/.test(normalized)?normalized:null;}
const response=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store, max-age=0','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"}});
const unavailable=()=>response({error:'receipt_unavailable'},404);
async function receiptId(db,company,branch,reference){return (await db.prepare(`SELECT id FROM issued_receipts WHERE company_id=?1 AND branch_id=?2 AND receipt_number=?3 AND receipt_kind='RETAIL_SALE' AND source_type='SALE' AND issue_status='ISSUED'`).bind(company,branch,reference).first())?.id;}

// sendNotice is an injected *private* category-specific OID adapter. The only
// outbound data is a normalized, customer-confirmed phone and an opaque link token.
// OID constructs the fixed message; no arbitrary SMS text crosses this interface.
// Reservation is persisted before transmission; ambiguous outcomes do not retry.
// The returned status never contains the phone, token, or message.
export async function dispatchGuestReceiptNotice(env,scope,input,sendNotice,now=utcNow()){
  if(env.GUEST_RECEIPT_LINKS_ENABLED!=='true'||scope?.authorizedRetail!==true||
    ![scope.companyId,scope.branchId,scope.actorId].every(v=>idPattern.test(v??''))||
    input?.channel!=='PRINT_SMS'||input.customerConfirmed!==true||input.phoneConfirmed!==true||typeof sendNotice!=='function')return {status:'NOT_REQUESTED'};
  const reference=normalizePurchaseReference(input.receiptReference), phone=normalizePhone(input.phone);
  if(!reference||!phone)return {status:'INVALID_REQUEST'};
  const db=env.DB;
  try{
    const row=await db.prepare(PURCHASE_LOOKUP_SQL).bind(scope.companyId,scope.branchId,reference).first();
    if(!row||!projectPurchaseLookup(row).customerReceipt)return {status:'RECEIPT_UNAVAILABLE'};
    const id=await receiptId(db,scope.companyId,scope.branchId,reference);
    if(!idPattern.test(id??''))return {status:'RECEIPT_UNAVAILABLE'};
    const token=newToken(), tokenHash=await digest(token);
    // Concurrent checkout retries must not send a second billable message.
    // Also require that the same receipt remains issued at reservation time.
    const reserved=await db.prepare(`INSERT INTO guest_receipt_links(company_id,branch_id,receipt_id,receipt_number,token_digest,created_at,expires_at,created_by)
      SELECT company_id,branch_id,id,receipt_number,?1,?2,?3,?4 FROM issued_receipts
      WHERE company_id=?5 AND branch_id=?6 AND id=?7 AND receipt_number=?8 AND receipt_kind='RETAIL_SALE' AND source_type='SALE' AND issue_status='ISSUED'
      ON CONFLICT(company_id,receipt_id) DO NOTHING`).bind(tokenHash,now,now+TTL,scope.actorId,scope.companyId,scope.branchId,id,reference).run();
    if(reserved?.meta?.changes!==1)return {status:'NOT_RESERVED'};
    try {
      const result=await sendNotice({category:'GUEST_RECEIPT',phone,linkToken:token,receiptId:id});
      const status=result?.accepted===true?'ACCEPTED':'DELIVERY_UNKNOWN';
      await db.prepare(`UPDATE guest_receipt_links SET send_state=?1,send_status_at=?2
        WHERE company_id=?3 AND receipt_id=?4 AND send_state='RESERVED'`).bind(status,now,scope.companyId,id).run();
      return {status};
    }catch{
      try{await db.prepare(`UPDATE guest_receipt_links SET send_state='DELIVERY_UNKNOWN',send_status_at=?1
        WHERE company_id=?2 AND receipt_id=?3 AND send_state='RESERVED'`).bind(now,scope.companyId,id).run();}catch{}
      return {status:'DELIVERY_UNKNOWN'};
    }
  }catch{return {status:'UNAVAILABLE'};}
}

// Return only workflow state for the recording staff member. Missing proposal
// schema, unavailable transport or an expired checkout never advertises SMS.
export async function guestNoticeState(env,scope,reference) {
  if(env.GUEST_RECEIPT_LINKS_ENABLED!=='true'||env.GUEST_RECEIPT_SMS_ENABLED!=='true'||
     !env.OID?.fetch||!env.ATLAS_GUEST_NOTICE_SERVICE_TOKEN||scope?.authorizedRetail!==true)return {};
  try {
    const row=await env.DB.prepare(`SELECT g.send_state AS status FROM sales s
      JOIN issued_receipts r ON r.company_id=s.company_id AND r.branch_id=s.branch_id
        AND r.source_type='SALE' AND r.source_id=s.id AND r.issue_status='ISSUED'
      LEFT JOIN guest_receipt_links g ON g.company_id=r.company_id AND g.receipt_id=r.id
      WHERE s.company_id=?1 AND s.branch_id=?2 AND s.receipt_number=?3 AND s.actor_id=?4
        AND s.status='COMPLETED' AND datetime(s.completed_at)>=datetime('now','-15 minutes')
        AND datetime(s.completed_at)<=datetime('now') LIMIT 1`
    ).bind(scope.companyId,scope.branchId,reference,scope.actorId).first();
    if(!row)return {};
    return row.status===null?{guestNoticeAvailable:true}:
      ['RESERVED','ACCEPTED','DELIVERY_UNKNOWN'].includes(row.status)?{guestNoticeStatus:row.status}:{};
  }catch{return {};}
}

// Production caller uses Atlas's existing private OID binding. The credential
// is independent of redemption and automatic account receipt resolution.
export async function prepareGuestNoticeTransport(request,env,scope) {
  if(env.GUEST_RECEIPT_SMS_ENABLED!=='true'||env.GUEST_RECEIPT_LINKS_ENABLED!=='true'||!env.OID?.fetch)return null;
  try {
    const secret=typeof env.ATLAS_GUEST_NOTICE_SERVICE_TOKEN==='string'?env.ATLAS_GUEST_NOTICE_SERVICE_TOKEN:await env.ATLAS_GUEST_NOTICE_SERVICE_TOKEN?.get?.();
    const bearer=request.headers.get('authorization')||'';
    if(typeof secret!=='string'||secret.length<32||secret.length>512||!bearer.startsWith('Bearer ')||bearer.length>8192)return null;
    return async notice=>{
      const result=await env.OID.fetch(new Request('https://oid/internal/atlas/guest-receipt-notice',{
        method:'POST',headers:{authorization:bearer,'content-type':'application/json',accept:'application/json',
          'x-otya-service':'atlas-guest-notices','x-otya-service-token':secret},
        body:JSON.stringify({company_id:scope.companyId,branch_id:scope.branchId,receipt_id:notice.receiptId,
          phone_number:notice.phone,link_token:notice.linkToken,consent:true}),
        signal:AbortSignal.timeout(10000),redirect:'error',
      }));
      if(result.status!==202||!/^application\/json(?:\s*;|$)/i.test(result.headers.get('content-type')||'')){
        void result.body?.cancel().catch(()=>{});return {accepted:false};
      }
      const body=await readJsonObject(result,1024);
      return {accepted:body.value?.ok===true&&body.value?.status==='accepted'};
    };
  }catch{return null;}
}

// Future public gateway forwards this one bounded JSON POST, never a GET or a
// token in a query string. A mistyped/recycled phone alone cannot read a receipt:
// the customer must also possess their existing printed receipt reference.
// This capability cannot list history, change records, or link an Otya account.
export async function redeemGuestReceipt(request,env,now=utcNow()){
  if(request.method!=='POST')return response({error:'method_not_allowed'},405);
  if(env.GUEST_RECEIPT_LINKS_ENABLED!=='true')return unavailable();
  if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||'')||new URL(request.url).search)return unavailable();
  const parsed=await readJsonObject(request,1024);
  if(parsed.error)return response({error:'invalid_request'},parsed.status);
  const v=parsed.value;
  if(Object.keys(v).length!==2||typeof v.token!=='string'||!pattern.test(v.token)||!normalizePurchaseReference(v.reference)||v.reference!==v.reference.trim())return unavailable();
  try{
    const tokenHash=await digest(v.token);
    // The lockout increment and matching grant selection share one statement.
    // No receipt-number or phone-only enumeration; unknown and locked links
    // are indistinguishable from expired links or incorrect printed references.
    const grant=await env.DB.prepare(`UPDATE guest_receipt_links SET failed_attempts=failed_attempts+CASE WHEN receipt_number=?1 THEN 0 ELSE 1 END
      WHERE token_digest=?2 AND expires_at>?3 AND revoked_at IS NULL AND failed_attempts<5
      RETURNING company_id,branch_id,receipt_id,receipt_number`).bind(v.reference,tokenHash,now).first();
    if(!grant||grant.receipt_number!==v.reference)return unavailable();
    const id=await receiptId(env.DB,grant.company_id,grant.branch_id,grant.receipt_number);
    if(id!==grant.receipt_id)return unavailable();
    const row=await env.DB.prepare(PURCHASE_LOOKUP_SQL).bind(grant.company_id,grant.branch_id,grant.receipt_number).first();
    const document=row&&projectPurchaseLookup(row).customerReceipt;
    return document?response({receipt:document}):unavailable();
  }catch{return unavailable();}
}

// Private OEnd-to-Atlas boundary; the public gateway never forwards bearer or
// cookies to this endpoint. Dedicated token is separate from identity tokens.
export async function handleGuestReceiptInternal(request,env,now=utcNow()){
  const url=new URL(request.url);
  if(url.origin!=='https://opoint.internal'||url.pathname!=='/internal/customer/guest-receipt'||url.search||env.GUEST_RECEIPT_LINKS_ENABLED!=='true')return unavailable();
  try{
    const expected=typeof env.GUEST_RECEIPT_SERVICE_TOKEN==='string'?env.GUEST_RECEIPT_SERVICE_TOKEN:await env.GUEST_RECEIPT_SERVICE_TOKEN?.get?.();
    const given=request.headers.get('x-otya-guest-receipt-token')||'';
    if(typeof expected!=='string'||expected.length<32||expected.length>512||given.length<32||given.length>512)return unavailable();
    const algorithm={name:'HMAC',hash:'SHA-256'},message=encoder.encode('otya:private-guest-receipt-v1');
    const [candidate,key]=await Promise.all([crypto.subtle.importKey('raw',encoder.encode(given),algorithm,false,['sign']),crypto.subtle.importKey('raw',encoder.encode(expected),algorithm,false,['verify'])]);
    if(!await crypto.subtle.verify('HMAC',key,await crypto.subtle.sign('HMAC',candidate,message),message))return unavailable();
    return redeemGuestReceipt(request,env,now);
  }catch{return unavailable();}
}
