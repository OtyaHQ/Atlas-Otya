import "server-only";
import { getOtyaSession, getOtyaWorkerBindings, hasSameOrigin, jsonResponse, readJsonBody } from "./otya-runtime";

const ID = /^[A-Za-z0-9._:-]{1,80}$/;
const KEY = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const ROLES = new Set(["OWNER","ADMIN","MANAGER"]);
const MAX_UGX = 1_000_000_000_000;
const whole = (v:unknown):v is number => typeof v==="number" && Number.isSafeInteger(v) && v>=0 && v<=MAX_UGX;
const id = (v:unknown):v is string => typeof v==="string" && ID.test(v);
const label = (v:unknown,max=160):v is string => typeof v==="string" && v.length>0 && v.length<=max && !/[\u0000-\u001f\u007f]/.test(v);
const record = (v:unknown):v is Record<string,unknown> => !!v && typeof v==="object" && !Array.isArray(v);
const only = (o:Record<string,unknown>,keys:string[])=>Object.keys(o).every(k=>keys.includes(k));
type Line = {productId:string;quantity:number};

function items(value:unknown):Line[]|null {
  if (!Array.isArray(value)||value.length<1||value.length>40) return null;
  const result:Line[]=[]; const seen=new Set<string>();
  for(const row of value) {
    if(!record(row)||!only(row,["productId","quantity"])||!id(row.productId)||seen.has(row.productId)||!whole(row.quantity)||row.quantity<1||row.quantity>10000) return null;
    seen.add(row.productId); result.push({productId:row.productId,quantity:row.quantity});
  }
  return result;
}
async function json(response:Response):Promise<unknown> {
  if (!response.body||!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(response.headers.get("content-type")||"")) throw new Error("invalid_response");
  const reader=response.body.getReader(); const decoder=new TextDecoder(); let size=0;let body="";
  try {for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>131072){await reader.cancel();throw new Error("too_large");}body+=decoder.decode(value,{stream:true});}return JSON.parse(body+decoder.decode());}
  finally {reader.releaseLock();}
}
function quoteProjection(data:unknown,requested:Line[]) {
  if (!record(data)||data.currency!=="UGX"||data.status!=="QUOTE_ONLY"||data.paymentInitiated!==false||data.stockReserved!==false||!whole(data.totalAmount)||data.totalAmount===0||!Array.isArray(data.lines)||data.lines.length!==requested.length) throw new Error("invalid_quote");
  const remaining=new Map(requested.map(line=>[line.productId,line.quantity]));let sum=0;
  const lines=data.lines.map(row=>{
    if(!record(row)||!id(row.productId)||remaining.get(row.productId)!==row.quantity||!label(row.name)||!label(row.sku,80)||!whole(row.unitPriceAmount)||!whole(row.lineTotalAmount)||!whole(row.quantity)||row.quantity*row.unitPriceAmount!==row.lineTotalAmount) throw new Error("invalid_line");
    remaining.delete(row.productId);sum+=row.lineTotalAmount;
    return {productId:row.productId,name:row.name,sku:row.sku,quantity:row.quantity,unitPriceAmount:row.unitPriceAmount,lineTotalAmount:row.lineTotalAmount};
  });
  if(remaining.size||sum!==data.totalAmount)throw new Error("invalid_total");
  return {currency:"UGX",status:"QUOTE_ONLY",totalAmount:sum,lines};
}

export async function retailCheckout(request:Request):Promise<Response> {
  if(request.method!=="POST") return jsonResponse({error:"method_not_allowed"},405);
  if(!hasSameOrigin(request)) return jsonResponse({error:"same_origin_required"},403);
  const url=new URL(request.url), p=url.searchParams;
  const companyId=p.get("companyId")||"",branchId=p.get("branchId")||"";
  if(!ID.test(companyId)||!ID.test(branchId)||[...p.keys()].some(k=>!["companyId","branchId"].includes(k)||p.getAll(k).length!==1))return jsonResponse({error:"invalid_checkout_scope"},400);
  const parsed=await readJsonBody(request,12000);
  if("error" in parsed)return jsonResponse({error:parsed.error},parsed.status);
  const body=parsed.value, action=body.action;
  const key=request.headers.get("idempotency-key")||"";
  let selection:Line[]|null=null, payload:Record<string,unknown>|undefined;
  if(action==="sessions"||action==="status"){
    if(!only(body,["action"])||(action==="status"&&!KEY.test(key)))return jsonResponse({error:"invalid_checkout_input"},400);
  }else if(action==="guest-notice"){
    if(!only(body,["action","receiptReference","phone","customerConfirmed","phoneConfirmed"])||
       !id(body.receiptReference)||typeof body.phone!=="string"||!/^\+2567\d{8}$/.test(body.phone)||
       body.customerConfirmed!==true||body.phoneConfirmed!==true)return jsonResponse({error:"invalid_checkout_input"},400);
    payload={channel:"PRINT_SMS",receiptReference:body.receiptReference,phone:body.phone,customerConfirmed:true,phoneConfirmed:true};
  }else if(action==="quote"||action==="sale"){
    selection=items(body.items);
    if(!selection)return jsonResponse({error:"invalid_checkout_items"},400);
    if(action==="quote"){
      if(!only(body,["action","items"]))return jsonResponse({error:"invalid_checkout_input"},400);
      payload={items:selection};
    }else{
      if(!only(body,["action","items","cashSessionId","expectedTotalAmount","cashReceived","customerPhone","customerReceiptRequested"])||!KEY.test(key)||!id(body.cashSessionId)||!whole(body.expectedTotalAmount)||body.expectedTotalAmount===0||body.cashReceived!==true||
        (body.customerPhone!==undefined ? typeof body.customerPhone!=="string"||!/^\+256[0-9]{9}$/.test(body.customerPhone)||body.customerReceiptRequested!==true : body.customerReceiptRequested!==undefined))return jsonResponse({error:"invalid_checkout_input"},400);
      payload={paymentMethod:"CASH",items:selection,cashSessionId:body.cashSessionId,expectedTotalAmount:body.expectedTotalAmount,...(body.customerPhone!==undefined?{customerPhone:body.customerPhone,customerReceiptRequested:true}:{})};
    }
  }else return jsonResponse({error:"invalid_checkout_action"},400);
  const lookup=await getOtyaSession(request);
  if("error" in lookup)return jsonResponse({error:lookup.error},lookup.status,lookup.cookieHeaders);
  if(!lookup.authenticated)return jsonResponse({error:"authentication_required"},401,lookup.cookieHeaders);
  const {session}=lookup;
  const member=session.memberships.find(m=>m.company_id===companyId&&m.status==="ACTIVE"&&ROLES.has(String(m.role_key)));
  if(!member)return jsonResponse({error:"retail_access_denied"},403,session.cookieHeaders);
  if(action!=="status"&&member.company_status!=="ACTIVE")return jsonResponse({error:"company_setup_incomplete"},423,session.cookieHeaders);
  const api=(await getOtyaWorkerBindings())?.OPOINT_API;
  const reply=(b:unknown,status=200)=>jsonResponse(b,status,session.cookieHeaders);
  if(!api)return reply({error:"checkout_unavailable"},503);
  const scope={authorization:"Bearer "+session.accessToken,accept:"application/json","X-Company-ID":companyId,"X-Branch-ID":branchId};
  const call=(path:string,method:string,data?:Record<string,unknown>,retryKey?:string)=>api.fetch(new Request("https://opoint"+path,{
    method,headers:{...scope,...(data?{"content-type":"application/json"}:{}),...(retryKey?{"idempotency-key":retryKey}:{})},
    ...(data?{body:JSON.stringify(data)}:{}),signal:AbortSignal.timeout(action==="guest-notice"?14000:8000),redirect:"manual",
  }));
  try{
    // An old backend silently ignores expectedTotalAmount. Never post to it.
    const cap=await call("/v1/capabilities","GET");
    const caps=cap.ok?await json(cap):null;
    if(!record(caps)||caps.reviewedCashCheckout!==true)return reply({error:"checkout_version_unavailable"},503);
    if(action==="sale"&&body.customerPhone!==undefined&&caps.automaticCustomerReceipts!==true)return reply({error:"automatic_receipts_unavailable"},503);
    if(action==="guest-notice"&&caps.guestReceiptSms!==true)return reply({error:"guest_notice_unavailable"},503);
    const path=action==="guest-notice"?"/v1/retail/guest-receipt-notice":action==="sessions"?"/v1/cash/sessions?workArea=RETAIL":action==="quote"?"/v1/retail/collection-quote":action==="status"?"/v1/retail/cash-sale-status":"/v1/sales";
    const upstream=await call(path,action==="sessions"||action==="status"?"GET":"POST",payload,action==="sale"||action==="status"?key:undefined);
    if(!upstream.ok){
      if(action==="status"&&upstream.status===404){await upstream.body?.cancel().catch(()=>{});return reply({error:"cash_sale_not_observed"},404);}
      let error:unknown;try{const b=await json(upstream);error=record(b)?b.error:null;}catch{}
      // Only explicit, pre-write rejection codes are allowed through. Every
      // unknown or transport failure is unconfirmed; never retry automatically.
      if(upstream.status===409&&error==="retail_total_changed")return reply({error:"retail_total_changed"},409);
      const known:Record<number,string>={400:"invalid_checkout_input",401:"authentication_required",403:"retail_access_denied",404:"checkout_record_not_found",409:"checkout_conflict",423:"company_setup_incomplete",429:"try_again_later"};
      return reply({error:known[upstream.status]||"checkout_unconfirmed"},known[upstream.status]?upstream.status:503);
    }
    const envelope=await json(upstream);
    if(!record(envelope))throw new Error("invalid_response");
    const data=envelope.data;
    if(action==="sessions"){
      if(!Array.isArray(data)||data.length>100)throw new Error("invalid_sessions");
      const privileged=["OWNER","ADMIN"].includes(String(member.role_key));
      const sessions=data.filter(row=>record(row)&&row.branch_id===branchId&&row.work_area==="RETAIL"&&row.status==="OPEN"&&(privileged||row.opened_by===session.identity.userId)).map(row=>{
        if(!id(row.id)||!label(row.cash_account_name))throw new Error("invalid_session");
        return {id:row.id,name:row.cash_account_name};
      });
      return reply({data:sessions,automaticCustomerReceipts:caps.automaticCustomerReceipts===true});
    }
    if(action==="quote")return reply({data:quoteProjection(data,selection!)});
    if(action==="guest-notice"){
      if(!record(data)||!["ACCEPTED","DELIVERY_UNKNOWN","NOT_RESERVED","NOT_REQUESTED","INVALID_REQUEST","RECEIPT_UNAVAILABLE","UNAVAILABLE"].includes(String(data.status)))throw new Error("invalid_notice");
      return reply({data:{status:data.status}});
    }
    if(!record(data)||!id(data.receiptNumber)||data.currency!=="UGX"||!whole(data.totalAmount)||data.totalAmount===0||!label(data.status,40))throw new Error("invalid_receipt");
    if(action==="sale"&&(data.status!=="COMPLETED"||data.totalAmount!==body.expectedTotalAmount||data.cashSessionId!==body.cashSessionId||!id(data.issuedReceiptId)))throw new Error("invalid_sale");
    return reply({data:{receiptNumber:data.receiptNumber,status:data.status,totalAmount:data.totalAmount,currency:"UGX"}},action==="sale"?201:200);
  }catch{return reply({error:"checkout_unconfirmed"},503);}
}
