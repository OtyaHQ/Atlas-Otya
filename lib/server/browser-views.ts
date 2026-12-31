import "server-only";
import { getOtyaSession, getOtyaWorkerBindings, jsonResponse, hasSameOrigin, readJsonBody } from "./otya-runtime";

const FINANCE_ROLES = new Set(["OWNER", "ADMIN", "ACCOUNTANT", "AUDITOR"]);
const FINANCE_KINDS = new Set(["expenses", "purchases", "reconciliations", "journals", "payments", "cash-sessions", "suppliers"]);
const VALID_ID = /^[A-Za-z0-9._:-]{1,80}$/;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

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

// The internal API already verifies the immutable receipt against the ledger.
 // Revalidate and project the public document here; never forward arbitrary keys.
function projectPrintableReceipt(input: unknown, record: Record<string, unknown>, safeItems: Array<{name:string;quantity:number;unitPrice:number;total:number}>) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      record.paymentState !== "CASH_RECORDED" || record.saleStatus !== "COMPLETED" ||
      record.receiptStatus !== "ISSUED" || record.paymentMethod !== "CASH") return null;
  const doc = input as Record<string, unknown>;
  const money = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
  const text = (v: unknown, max: number): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
  const { reference, companyName, branchName, issuedAt, currency, paymentMethod, subtotal, discount, tax, total, items } = doc;
  if (!text(reference,80) || reference !== record.receiptNumber || !text(companyName,160) ||
      !text(branchName,160) || branchName !== record.branchName || !text(issuedAt,35) ||
      !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z?$/.test(issuedAt) ||
      !Number.isFinite(Date.parse(issuedAt.replace(" ","T")+(issuedAt.endsWith("Z")?"":"Z"))) ||
      currency !== "UGX" || paymentMethod !== "CASH" ||
      !money(subtotal)||!money(discount)||!money(tax)||!money(total)||total<=0||total!==record.totalAmount||
      discount>subtotal||subtotal-discount+tax!==total||!Array.isArray(items)||items.length===0||items.length>200||items.length!==safeItems.length) return null;
  const projected: Array<{name:string;quantity:number;unitPrice:number;discount:number;total:number}> = [];
  let grossTotal=0, discountTotal=0;
  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const {name,quantity,unitPrice,discount:lineDiscount,total:lineTotal}=item;
    if(!text(name,300)||!money(quantity)||quantity===0||!money(unitPrice)||!money(lineDiscount)||!money(lineTotal)) return null;
    const gross=quantity*unitPrice;
    if(!money(gross)||lineDiscount>gross||gross-lineDiscount!==lineTotal) return null;
    grossTotal+=gross;discountTotal+=lineDiscount;
    if(!money(grossTotal)||!money(discountTotal))return null;
    projected.push({name,quantity,unitPrice,discount:lineDiscount,total:lineTotal});
  }
  const fingerprint=(item:{name:string;quantity:number;unitPrice:number;total:number})=>JSON.stringify([item.name,item.quantity,item.unitPrice,item.total]);
  const expected=safeItems.map(fingerprint).sort();
  if(grossTotal!==subtotal||discountTotal!==discount||projected.map(fingerprint).sort().some((v,i)=>v!==expected[i])) return null;
  return {reference,companyName,branchName,issuedAt,currency,paymentMethod,subtotal,discount,tax,total,items:projected};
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
  if (view !== "products" && view !== "purchase-lookup" && view !== "recent-purchases" && !FINANCE_ROLES.has(String(membership.role_key))) {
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
      const { receiptNumber, saleStatus, currency, totalAmount, completedAt, branchName, customerLinked, receiptStatus, paymentState, paymentMethod, items } = record;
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
      const customerReceipt = projectPrintableReceipt(record.customerReceipt, record, safeItems);
      return jsonResponse({ data: { receiptNumber, saleStatus, currency, totalAmount,
        completedAt: typeof completedAt === "string" ? completedAt : null, branchName, customerLinked, receiptStatus,
        paymentState, paymentMethod: typeof paymentMethod === "string" ? paymentMethod : null, items: safeItems,
        ...(customerReceipt ? { customerReceipt,
          ...(record.guestNoticeAvailable===true?{guestNoticeAvailable:true}:{}),
          ...(["RESERVED","ACCEPTED","DELIVERY_UNKNOWN"].includes(String(record.guestNoticeStatus))?{guestNoticeStatus:record.guestNoticeStatus}:{})
        } : {}) } }, 200, session.cookieHeaders);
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



// Catalog writes use the same private BFF, fixed backend path and company scope.
// Backend membership, company activation and retail assignment checks remain authoritative.
export async function writeBrowserView(request: Request): Promise<Response> {
  if (request.method !== "POST") return jsonResponse({error:"method_not_allowed"},405);
  if (!hasSameOrigin(request)) return jsonResponse({error:"same_origin_required"},403);
  const params = new URL(request.url).searchParams;
  const companyId = params.get("companyId") || "";
  if (!VALID_ID.test(companyId) || params.get("view") !== "products" ||
      params.getAll("companyId").length !== 1 || params.getAll("view").length !== 1 ||
      [...params.keys()].some(key => !["companyId","view"].includes(key))) {
    return jsonResponse({error:"invalid_product_action"},400);
  }
  const parsed = await readJsonBody(request,4096);
  if ("error" in parsed) return jsonResponse({error:parsed.error},parsed.status);
  const body = parsed.value;
  const keys = ["sku","name","costAmount","sellingAmount","unitOfMeasure"];
  if (Object.keys(body).some(key => !keys.includes(key)) ||
      typeof body.sku !== "string" || typeof body.name !== "string" ||
      typeof body.unitOfMeasure !== "string" ||
      typeof body.costAmount !== "number" || typeof body.sellingAmount !== "number") {
    return jsonResponse({error:"invalid_product_input"},400);
  }
  const lookup = await getOtyaSession(request);
  if ("error" in lookup) return jsonResponse({error:lookup.error},lookup.status,lookup.cookieHeaders);
  if (!lookup.authenticated) return jsonResponse({error:"authentication_required"},401,lookup.cookieHeaders);
  const {session} = lookup;
  const membership = session.memberships.find(member => member.company_id === companyId && member.status === "ACTIVE");
  if (!membership || !["OWNER","ADMIN","MANAGER"].includes(String(membership.role_key))) {
    return jsonResponse({error:"product_access_denied"},403,session.cookieHeaders);
  }
  const bindings = await getOtyaWorkerBindings();
  if (!bindings?.OPOINT_API) return jsonResponse({error:"company_service_unavailable"},503,session.cookieHeaders);
  const target = new URL("/v1/products","https://opoint");
  target.searchParams.set("companyId",companyId);
  try {
    const upstream = await bindings.OPOINT_API.fetch(new Request(target,{
      method:"POST", headers:{authorization:`Bearer ${session.accessToken}`,"content-type":"application/json",accept:"application/json","X-Company-ID":companyId},
      body:JSON.stringify(Object.fromEntries(keys.map(key=>[key,body[key]]))),
      signal:AbortSignal.timeout(8000),redirect:"manual",
    }));
    if (upstream.status !== 201) {
      await upstream.body?.cancel().catch(()=>{});
      const errors:Record<number,string> = {400:"invalid_product_input",401:"authentication_required",403:"product_access_denied",409:"product_sku_already_exists",423:"company_setup_incomplete",429:"try_again_later"};
      return jsonResponse({error:errors[upstream.status] || "product_creation_unconfirmed"},errors[upstream.status] ? upstream.status : 503,session.cookieHeaders);
    }
    const envelope = await boundedJson(upstream) as {data?:{id?:unknown}};
    if (typeof envelope?.data?.id !== "string" || !VALID_ID.test(envelope.data.id)) throw new Error("invalid_product_response");
    return jsonResponse({data:{id:envelope.data.id}},201,session.cookieHeaders);
  } catch {
    // The backend may have committed before a connection failure. Never retry a write automatically.
    return jsonResponse({error:"product_creation_unconfirmed"},503,session.cookieHeaders);
  }
}

