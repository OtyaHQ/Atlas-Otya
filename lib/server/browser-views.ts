import "server-only";
import { getOtyaSession, getOtyaWorkerBindings, jsonResponse } from "./otya-runtime";

const FINANCE_ROLES = new Set(["OWNER", "ADMIN", "ACCOUNTANT", "AUDITOR"]);
const FINANCE_KINDS = new Set(["expenses", "purchases", "reconciliations", "journals", "payments", "cash-sessions", "suppliers"]);
const VALID_ID = /^[A-Za-z0-9._:-]{1,80}$/;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const isAmount = (value:unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

async function boundedJson(response: Response): Promise<unknown> {
  if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(response.headers.get("content-type") || "") || !response.body) throw new Error("invalid_response");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error("response_too_large");
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    reader.releaseLock();
  }
}

export async function readBrowserView(request: Request): Promise<Response> {
  if (request.method !== "GET") return jsonResponse({ error: "method_not_allowed" }, 405);
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  if ((origin && origin !== url.origin) || (fetchSite && !["same-origin", "none"].includes(fetchSite))) {
    return jsonResponse({ error: "same_origin_required" }, 403);
  }
  const params = url.searchParams;
  const companyId = params.get("companyId") || "";
  const view = params.get("view");
  const kind = params.get("kind") || "";
  const search = (params.get("q") || "").trim();
  const allowed = new Set(["view", "companyId", ...(view === "finance-records" ? ["kind"] : []), ...(view === "products" ? ["q"] : []), ...(view === "purchase-lookup" ? ["branchId","receipt"] : view === "recent-purchases" ? ["branchId"] : [])]);
  if (!VALID_ID.test(companyId) || [...params.keys()].some(key => !allowed.has(key) || params.getAll(key).length !== 1)) {
    return jsonResponse({ error: "invalid_company_query" }, 400);
  }
  if (search.length > 80 || /[\u0000-\u001f\u007f]/.test(search)) return jsonResponse({ error: "invalid_catalog_search" }, 400);
  const branchId = params.get("branchId") || "";
  const receipt = (params.get("receipt") || "").trim();
  if ((view === "purchase-lookup" || view === "recent-purchases") && (!VALID_ID.test(branchId) || (view === "purchase-lookup" && !VALID_ID.test(receipt)))) {
    return jsonResponse({ error: "invalid_purchase_query" }, 400);
  }
  let path: string;
  switch (view) {
    case "stock-options": path = "/v1/retail/stock-options"; break;
    case "recent-purchases": path = "/v1/sales"; break;
    case "purchase-lookup": path = "/v1/retail/purchase-lookup"; break;
    case "products": path = "/v1/products"; break;
    case "finance-overview": path = "/v1/finance/overview"; break;
    case "finance-records":
      if (!FINANCE_KINDS.has(kind)) return jsonResponse({ error: "invalid_finance_record_type" }, 400);
      path = "/v1/finance/records"; break;
    default: return jsonResponse({ error: "unsupported_browser_view" }, 400);
  }

  const lookup = await getOtyaSession(request);
  if ("error" in lookup) return jsonResponse({ error: lookup.error }, lookup.status, lookup.cookieHeaders);
  if (!lookup.authenticated) return jsonResponse({ error: "authentication_required" }, 401, lookup.cookieHeaders);
  const { session } = lookup;
  const membership = session.memberships.find(member => member.company_id === companyId && member.status === "ACTIVE");
  if (!membership) return jsonResponse({ error: "company_access_denied" }, 403, session.cookieHeaders);
  if(view==="stock-options"&&!["OWNER","ADMIN"].includes(String(membership.role_key))) return jsonResponse({error:"stock_access_denied"},403,session.cookieHeaders);
  if (view !== "stock-options" && view !== "products" && view !== "purchase-lookup" && view !== "recent-purchases" && !FINANCE_ROLES.has(String(membership.role_key))) {
    return jsonResponse({ error: "finance_access_denied" }, 403, session.cookieHeaders);
  }
  const bindings = await getOtyaWorkerBindings();
  if (!bindings?.OPOINT_API) return jsonResponse({ error: "company_service_unavailable" }, 503, session.cookieHeaders);

  const target = new URL(path, "https://opoint");
  target.searchParams.set("companyId", companyId);
  if (view === "finance-records") target.searchParams.set("kind", kind);
  if (view === "products" && search) target.searchParams.set("q", search);
  if (view === "purchase-lookup" || view === "recent-purchases") target.searchParams.set("branchId", branchId);
  if (view === "purchase-lookup") target.searchParams.set("receipt", receipt);
  let upstream: Response;
  try {
    upstream = await bindings.OPOINT_API.fetch(new Request(target, {
      method: "GET",
      headers: { authorization: `Bearer ${session.accessToken}`, accept: "application/json", "X-Company-ID": companyId },
      signal: AbortSignal.timeout(8_000),
    }));
  } catch {
    return jsonResponse({ error: "company_service_unavailable" }, 503, session.cookieHeaders);
  }
  if (!upstream.ok) {
    await upstream.body?.cancel().catch(() => {});
    return jsonResponse({ error: "company_view_unavailable" }, upstream.status >= 500 ? 503 : upstream.status, session.cookieHeaders);
  }
  try {
    const envelope = await boundedJson(upstream) as { data?: unknown } | null;
    const data = envelope?.data;
    if (view === "finance-overview" || view === "purchase-lookup") {
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("invalid_data");
    } else if (!Array.isArray(data) || data.some(row => !row || typeof row !== "object" || Array.isArray(row))) {
      throw new Error("invalid_data");
    }
    if (view === "purchase-lookup") {
      const record = data as Record<string, unknown>;
      const { receiptNumber, saleStatus, currency, totalAmount, completedAt, branchName, customerLinked, receiptStatus, paymentState, paymentMethod, items, subtotalAmount, discountAmount, taxAmount, cashReceiptPrintable, receiptDetails, handoverRecordedAt, pickupStatus, pickupItems, lastPickupAt, pickupAllowed,returnItems,returnAllowed } = record;
      if (receiptNumber !== receipt || currency !== "UGX" || typeof totalAmount !== "number" ||
          !Number.isSafeInteger(totalAmount) || totalAmount < 0 ||
          typeof saleStatus !== "string" || typeof branchName !== "string" ||
          typeof customerLinked !== "boolean" || typeof receiptStatus !== "string" ||
          typeof paymentState !== "string" || !["NOT_CONFIRMED","REVERSAL_REVIEW","CASH_RECORDED","ELECTRONIC_REVIEW","RECORD_REVIEW"].includes(paymentState) ||
          !Array.isArray(items)) throw new Error("invalid_purchase");
      const safeItems = items.map(item => {
        if (!item || typeof item !== "object" || typeof item.sku !== "string" || typeof item.name !== "string" ||
            !Number.isSafeInteger(item.quantity) || item.quantity <= 0 ||
            !Number.isSafeInteger(item.unitPrice) || item.unitPrice < 0 ||
            !Number.isSafeInteger(item.total) || item.total < 0) throw new Error("invalid_purchase_item");
        return { sku:item.sku, name:item.name, quantity:item.quantity, unitPrice:item.unitPrice, total:item.total };
      });
      const validTotals = isAmount(subtotalAmount) && isAmount(discountAmount) && isAmount(taxAmount)
        && discountAmount <= subtotalAmount && subtotalAmount - discountAmount + taxAmount === totalAmount;
      const printable = cashReceiptPrintable === true && validTotals && paymentState === "CASH_RECORDED"
        && receiptStatus === "ISSUED" && saleStatus === "COMPLETED" && paymentMethod === "CASH";
      const d = printable && receiptDetails && typeof receiptDetails === "object" && !Array.isArray(receiptDetails)
        ? receiptDetails as Record<string, unknown> : null;
      const receiptText = (key:string,max=160) => typeof d?.[key] === "string"
        ? (d[key] as string).replace(/[\u0000-\u001f\u007f]/g," ").trim().slice(0,max) || null : null;
      const validTender = d && isAmount(d.tenderedAmount) && isAmount(d.changeAmount)
        && d.tenderedAmount >= totalAmount && d.tenderedAmount-totalAmount === d.changeAmount;
      const safeReceiptDetails = d ? {
        sellerName:receiptText("sellerName"), registrationReference:receiptText("registrationReference",100),
        registeredOffice:receiptText("registeredOffice",240), branchName:receiptText("branchName"),
        branchAddress:receiptText("branchAddress",240), publicPhone:receiptText("publicPhone",32),
        staffName:receiptText("staffName"), employeeNumber:receiptText("employeeNumber",40),
        customerName:customerLinked ? receiptText("customerName") : null,
        tenderedAmount:validTender ? d.tenderedAmount : null, changeAmount:validTender ? d.changeAmount : null,
      } : null;
      const pickupState = typeof pickupStatus==="string" && ["NOT_RECORDED","PARTIAL","COMPLETE","REVIEW"].includes(pickupStatus) ? pickupStatus : "REVIEW";
      const safeMovements = (items:unknown) => Array.isArray(items) ? items.map(item=>{
        if(!item || typeof item!=="object" || typeof item.sku!=="string" ||
           !isAmount(item.quantity)||!isAmount(item.collected)||!isAmount(item.remaining)||
           item.collected+item.remaining!==item.quantity||!Array.isArray(item.serials)) throw new Error("invalid_pickup_record");
        const serials=item.serials.map((unit:unknown)=>{
          if(!unit||typeof unit!=="object")throw new Error("invalid_pickup_unit");
          const v=unit as Record<string,unknown>;
          if(typeof v.serial!=="string"||!/^[A-Z0-9][A-Z0-9._:-]{2,63}$/.test(v.serial)||typeof v.collected!=="boolean")throw new Error("invalid_pickup_unit");
          return {serial:v.serial,collected:v.collected};
        });
        if(serials.length && (serials.length!==item.quantity||serials.filter((x:{collected:boolean})=>x.collected).length!==item.collected))throw new Error("invalid_pickup_totals");
        return {sku:item.sku,quantity:item.quantity,collected:item.collected,remaining:item.remaining,serials};
      }) : [];
      const safePickupItems=safeMovements(pickupItems),safeReturnItems=safeMovements(returnItems);
      const verifiedPrintable = printable && !!safeReceiptDetails?.staffName && !!safeReceiptDetails?.branchName && (!customerLinked || !!safeReceiptDetails?.customerName);
      return jsonResponse({ data: { receiptNumber, saleStatus, currency, totalAmount,
        ...(validTotals ? {subtotalAmount,discountAmount,taxAmount} : {}),
        cashReceiptPrintable: verifiedPrintable, receiptDetails:verifiedPrintable ? safeReceiptDetails : null,
        handoverRecordedAt:typeof handoverRecordedAt === "string" ? handoverRecordedAt : null,
        pickupStatus:pickupState,pickupItems:safePickupItems,lastPickupAt:typeof lastPickupAt==="string"?lastPickupAt:null,
        pickupAllowed:verifiedPrintable && pickupAllowed===true && ["NOT_RECORDED","PARTIAL"].includes(pickupState),
        returnItems:safeReturnItems,returnAllowed:returnAllowed===true&&safeReturnItems.some(x=>x.remaining>0),
        completedAt: typeof completedAt === "string" ? completedAt : null, branchName, customerLinked, receiptStatus,
        paymentState, paymentMethod: typeof paymentMethod === "string" ? paymentMethod : null, items: safeItems } }, 200, session.cookieHeaders);
    }
    if (view === "recent-purchases" && Array.isArray(data)) {
      const visible = data.map(row => {
        const { receipt_number, status, total_amount, created_at } = row;
        if (typeof receipt_number !== "string" || !VALID_ID.test(receipt_number) ||
            typeof status !== "string" || !Number.isSafeInteger(total_amount) || total_amount < 0 ||
            typeof created_at !== "string") throw new Error("invalid_sale_summary");
        return { receiptNumber:receipt_number, saleStatus:status, totalAmount:total_amount, createdAt:created_at };
      });
      return jsonResponse({ data:visible }, 200, session.cookieHeaders);
    }
    if(view==="stock-options"&&Array.isArray(data)){
      const rows=data.map(row=>{
        const {product_id,sku,name,location_id,branch_id,branch_name,location_name,quantity_on_hand,serial_required,serial_registration_allowed}=row;
        if(typeof product_id!=="string"||typeof location_id!=="string"||typeof branch_id!=="string"||!isAmount(quantity_on_hand)||
          typeof sku!=="string"||typeof name!=="string"||typeof branch_name!=="string"||typeof location_name!=="string")throw new Error("invalid_stock_option");
        return {productId:product_id,sku,name,locationId:location_id,branchId:branch_id,branchName:branch_name,locationName:location_name,quantity:quantity_on_hand,serialRequired:serial_required===1,serialRegistrationAllowed:serial_registration_allowed===1};
      });
      return jsonResponse({data:rows},200,session.cookieHeaders);
    }
    // Staff catalog projection: expose the barcode and selling price only.
    // Wholesale cost, margin, suppliers and internal metadata never leave this BFF.
    const visibleData = view === "products" && Array.isArray(data)
      ? data.map(row => {
          const { id, name, sku, unit_of_measure, status, barcode, selling_amount, currency } = row;
          if (typeof id !== "string") throw new Error("invalid_product");
          const validPrice = currency === "UGX" && Number.isSafeInteger(selling_amount) && selling_amount >= 0;
          return { id, name, sku, unit_of_measure, status,
            ...(typeof barcode === "string" ? { barcode } : {}),
            ...(validPrice ? { selling_amount, currency } : {}) };
        })
      : data;
    // Never expose unrecognized envelope fields or service response headers.
    return jsonResponse({ data: visibleData }, 200, session.cookieHeaders);
  } catch {
    return jsonResponse({ error: "company_response_invalid" }, 502, session.cookieHeaders);
  }
}

// Narrow mutation proxy. The browser never receives an OID bearer token.
export async function submitPickup(request: Request): Promise<Response> {
  const url=new URL(request.url);
  if(request.method!=="POST"||request.headers.get("origin")!==url.origin||
     (request.headers.get("sec-fetch-site") && request.headers.get("sec-fetch-site")!=="same-origin"))
    return jsonResponse({error:"same_origin_required"},403);
  const params=url.searchParams,companyId=params.get("companyId")||"",branchId=params.get("branchId")||"";
  const view=params.get("view")||"",isReturn=view==="return",isTransfer=view==="transfer",isSerial=view==="serial-registration";
  if(!["pickup","return","transfer","serial-registration"].includes(view)||!VALID_ID.test(companyId)||!VALID_ID.test(branchId)||
      [...params.keys()].some(k=>!["view","companyId","branchId"].includes(k)||params.getAll(k).length!==1))
    return jsonResponse({error:"invalid_pickup_query"},400);
  const key=request.headers.get("idempotency-key")||"";
  if(!/^[A-Za-z0-9._:-]{8,80}$/.test(key)||!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type")||"")||!request.body)
    return jsonResponse({error:"invalid_pickup_request"},400);
  // Bound the body even for chunked transfer.
  const reader=request.body.getReader(),decoder=new TextDecoder("utf-8",{fatal:true});
  let text="",bytes=0,receipt="";
  try {
    while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;
      if(bytes>8192){await reader.cancel();return jsonResponse({error:"request_too_large"},413);}
      text+=decoder.decode(value,{stream:true});}
    text+=decoder.decode();const payload=JSON.parse(text);receipt=payload?.receipt;
    if(!isTransfer&&!isSerial&&(typeof receipt!=="string"||!VALID_ID.test(receipt)))throw new Error("invalid_receipt");
  }catch{return jsonResponse({error:"invalid_pickup_request"},400);}finally{reader.releaseLock();}
  const lookup=await getOtyaSession(request);
  if("error" in lookup)return jsonResponse({error:lookup.error},lookup.status,lookup.cookieHeaders);
  if(!lookup.authenticated)return jsonResponse({error:"authentication_required"},401,lookup.cookieHeaders);
  const {session}=lookup;
  const membership=session.memberships.find(member=>member.company_id===companyId&&member.status==="ACTIVE");
  if(!membership||!(isTransfer||isSerial?["OWNER","ADMIN"]:["OWNER","ADMIN","MANAGER","CASHIER"]).includes(String(membership.role_key)))
    return jsonResponse({error:"retail_access_denied"},403,session.cookieHeaders);
  const bindings=await getOtyaWorkerBindings();
  if(!bindings?.OPOINT_API)return jsonResponse({error:"company_service_unavailable"},503,session.cookieHeaders);
  const target=new URL(isTransfer?"/v1/retail/transfers":isSerial?"/v1/retail/serial-units":isReturn?"/v1/retail/returns":"/v1/retail/pickups","https://opoint");
  target.searchParams.set("companyId",companyId);target.searchParams.set("branchId",branchId);
  try{
    const upstream=await bindings.OPOINT_API.fetch(new Request(target,{
      method:"POST",body:text,headers:{authorization:`Bearer ${session.accessToken}`, "X-Company-ID":companyId,
        "X-Branch-ID":branchId,"content-type":"application/json","idempotency-key":key},signal:AbortSignal.timeout(8000)}));
    if(!upstream.ok){await upstream.body?.cancel().catch(()=>{});return jsonResponse({error:"pickup_not_confirmed"},upstream.status>=500?503:upstream.status,session.cookieHeaders);}
    const envelope=await boundedJson(upstream) as {data?:Record<string,unknown>};
    if(isTransfer||isSerial){
      const d=envelope?.data;
      if(!d||(isTransfer?typeof d.transferId!=="string"||d.status!=="CONFIRMED_PHYSICAL_TRANSFER":d.registered!==true||typeof d.serial!=="string"))throw new Error("invalid_stock_response");
      return jsonResponse({data:isTransfer?{transferId:d.transferId,status:d.status}:{serial:d.serial,registered:true}},upstream.status,session.cookieHeaders);
    }
    if(isReturn){
      const d=envelope?.data;
      if(!d||d.receiptNumber!==receipt||typeof d.returnId!=="string"||typeof d.recordedAt!=="string"||d.status!=="RECEIVED_FOR_INSPECTION"||d.refundIssued!==false||d.stockRestored!==false)throw new Error("invalid_return_response");
      return jsonResponse({data:{receiptNumber:receipt,returnId:d.returnId,recordedAt:d.recordedAt,status:d.status,refundIssued:false,stockRestored:false}},upstream.status,session.cookieHeaders);
    }
    if(!envelope?.data||envelope.data.receiptNumber!==receipt||typeof envelope.data.handoverRecordedAt!=="string"||
      envelope.data.kind!=="STAFF_PICKUP_ACKNOWLEDGEMENT")throw new Error("invalid_pickup_response");
    return jsonResponse({data:{receiptNumber:envelope.data.receiptNumber,handoverRecordedAt:envelope.data.handoverRecordedAt,kind:envelope.data.kind}},upstream.status,session.cookieHeaders);
  }catch{return jsonResponse({error:"pickup_confirmation_unavailable_retry_same_key"},503,session.cookieHeaders);}
}
