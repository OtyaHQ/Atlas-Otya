// Shared retail-only quote and confirmed-payment decision boundaries.
// All catalogue/sale/intent/evidence rows must be loaded by authorized server
// handlers, never accepted from a client. No provider calls or ledger writes.
import { calculateSaleAmounts } from "./sales.mjs";
const ID = /^[A-Za-z0-9._:-]{1,80}$/;
const REFERENCE = /^[A-Za-z0-9_|.:-]{1,256}$/;
const wholePositive = x => Number.isSafeInteger(x) && x > 0 && x <= 1_000_000_000_000;
const fail = (error, status = 400) => ({ error, status });

export function normalizeRetailQuoteRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).some(key => key !== "items") ||
      !Array.isArray(body.items) || body.items.length < 1 || body.items.length > 40)
    return fail("invalid_retail_quote");
  const seen = new Set();
  const items = [];
  for (const item of body.items) {
    if (!item || typeof item !== "object" || Array.isArray(item) ||
        Object.keys(item).some(key => !["productId", "quantity"].includes(key)) ||
        typeof item.productId !== "string" || !ID.test(item.productId) ||
        seen.has(item.productId) || !Number.isSafeInteger(item.quantity) ||
        item.quantity < 1 || item.quantity > 10_000) return fail("invalid_retail_quote_items");
    seen.add(item.productId);
    items.push({productId:item.productId, quantity:item.quantity});
  }
  return {value:items};
}

export function createRetailQuote(items, products, stockByProduct) {
  // Only the owning Atlas service obtains these server-side rows. The same
  // price calculation serves customer and staff-initiated full-price purchases.
  const normalized = normalizeRetailQuoteRequest({items});
  if (normalized.error) return normalized;
  if (!Array.isArray(products) || !(stockByProduct instanceof Map)) return fail("retail_catalog_unavailable",503);
  const selection = new Map();
  for (const product of products) {
    if (!product || typeof product.id !== "string" || selection.has(product.id)) return fail("retail_catalog_unavailable",503);
    selection.set(product.id, product);
  }
  const lines = [];
  for (const item of normalized.value) {
    const product = selection.get(item.productId);
    if (!product || product.status !== "ACTIVE" || product.currency !== "UGX") return fail("active_products_required",409);
    if (typeof product.name !== "string" || !product.name.trim() ||
        typeof product.sku !== "string" || !product.sku.trim() ||
        !Number.isSafeInteger(product.selling_amount) || product.selling_amount < 0 ||
        ![0,1].includes(product.track_stock)) return fail("retail_catalog_unavailable",503);
    if (product.track_stock === 1) {
      const available = stockByProduct.get(item.productId) ?? 0;
      if (!Number.isSafeInteger(available) || available < 0) return fail("retail_stock_unavailable",503);
      if (available < item.quantity) return fail("insufficient_stock",409);
    }
    if(product.serial_required===1 && (!Number.isSafeInteger(product.serial_available)||product.serial_available<item.quantity))
      return fail("insufficient_registered_serial_stock",409);
    lines.push({productId:item.productId,quantity:item.quantity,unitPriceAmount:product.selling_amount,unitCostAmount:0,discountAmount:0});
  }
  const amounts = calculateSaleAmounts(lines,0);
  if (!amounts.ok || !wholePositive(amounts.value.totalAmount)) return fail("retail_total_invalid");
  return {value:{
    currency:"UGX", status:"QUOTE_ONLY", totalAmount:amounts.value.totalAmount,
    lines:amounts.value.lines.map(line=>({
      productId:line.productId, name:selection.get(line.productId).name, sku:selection.get(line.productId).sku,
      quantity:line.quantity, unitPriceAmount:line.unitPriceAmount, lineTotalAmount:line.lineTotalAmount,
      ...(selection.get(line.productId).serial_required===1?{serialSelectionRequired:true}:{}),
    })),
    // No reservation, no collection authorized, no paid status or external URL.
    paymentInitiated:false, stockReserved:false,
  }};
}

// A status inquiry is not settlement. Independently loaded merchant-account
// evidence must bind the same order and provider reference to the same tenant,
// outlet, environment, amount and currency before the posting gate opens.
// No browser or staff-entered data may be passed as this confirmation.
export function reconcileRetailCollectionEvidence({inquiry,confirmation,sale,profile}={}) {
  const unknown={state:"REVIEW_REQUIRED"};
  if(!inquiry||!confirmation||!sale||!profile||
    inquiry.state!=="APPROVED_EVIDENCE"||!["MERCHANT_STATEMENT","AUTHENTICATED_PROVIDER_FEED"].includes(confirmation.source)||
    confirmation.status!=="SUCCEEDED"||confirmation.reversalPending!==false||
    confirmation.companyId!==sale.company_id||confirmation.branchId!==sale.branch_id||
    confirmation.environment!==profile.environment||inquiry.environment!==profile.environment||
    confirmation.merchantCode!==profile.merchantCode||confirmation.currency!=="UGX"||
    confirmation.reference!==inquiry.reference||confirmation.providerReference!==inquiry.providerReference||
    confirmation.amountUGX!==inquiry.amountUGX||confirmation.amountUGX!==sale.total_amount||
    !wholePositive(confirmation.amountUGX)||!REFERENCE.test(confirmation.reference||"")||
    !REFERENCE.test(confirmation.providerReference||""))return unknown;
  return {state:"APPROVED_EVIDENCE",merchantCurrencyVerified:true,companyId:confirmation.companyId,branchId:confirmation.branchId,
    environment:confirmation.environment,merchantCode:confirmation.merchantCode,currency:"UGX",reference:confirmation.reference,
    providerReference:confirmation.providerReference,amountUGX:confirmation.amountUGX,source:confirmation.source,reversalPending:false};
}

// Prepare an exact-amount eligibility decision for a future atomic posting
// service. Provider inquiry or a callback alone is not sufficient; trusted
// merchant-specific evidence must have been independently reconciled.
export function assessFullRetailCollection({sale, intent, profile, evidence} = {}) {
  if (!sale || !intent || !profile || !evidence ||
      sale.status !== "PENDING" || sale.currency !== "UGX" || !wholePositive(sale.total_amount) ||
      !ID.test(sale.id ?? "") || !ID.test(sale.company_id ?? "") || !ID.test(sale.branch_id ?? "") ||
      intent.company_id !== sale.company_id || intent.branch_id !== sale.branch_id ||
      intent.source_type !== "SALE" || intent.source_id !== sale.id || intent.operation_type !== "COLLECTION" ||
      intent.provider_code !== "QUICKTELLER" || !["PENDING","UNKNOWN"].includes(intent.status) ||
      intent.currency !== "UGX" || intent.amount !== sale.total_amount ||
      !["sandbox","production"].includes(profile.environment) ||
      typeof profile.merchantCode !== "string" || !profile.merchantCode ||
      typeof intent.external_reference !== "string" || !REFERENCE.test(intent.external_reference))
    return {state:"REVIEW_REQUIRED",reason:"SALE_OR_INTENT_MISMATCH"};
  if (evidence.state !== "APPROVED_EVIDENCE" || evidence.merchantCurrencyVerified !== true ||
      evidence.companyId!==sale.company_id || evidence.branchId!==sale.branch_id ||
      !["MERCHANT_STATEMENT","AUTHENTICATED_PROVIDER_FEED"].includes(evidence.source) || evidence.reversalPending!==false ||
      evidence.environment !== profile.environment || evidence.merchantCode !== profile.merchantCode ||
      evidence.currency !== "UGX" || evidence.reference !== intent.external_reference ||
      evidence.amountUGX !== sale.total_amount || typeof evidence.providerReference !== "string" ||
      !REFERENCE.test(evidence.providerReference) ||
      (intent.provider_reference && intent.provider_reference !== evidence.providerReference))
    return {state:"REVIEW_REQUIRED",reason:"PAYMENT_EVIDENCE_UNCONFIRMED"};
  // The caller must still fence transaction state, uniqueness, exact tender,
  // stock, balanced journal and receipt outbox in one DB transaction.
  return {state:"ELIGIBLE_FOR_ATOMIC_POSTING",amountUGX:sale.total_amount};
}

// Staff/customer-facing sale completion response never exposes unit costs.
// Preserve the accounting values in private ledger/sale records.
export function projectCashSaleReceipt(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("invalid_receipt_projection");
  const fields = ["id","receiptNumber","status","currency","subtotalAmount","discountAmount","taxAmount","totalAmount","cashSessionId","receiptStatus"];
  return Object.fromEntries(fields.filter(key=>Object.hasOwn(data,key)).map(key=>[key,data[key]]));
}

const COST_ROLES = new Set(["OWNER","ADMIN","MANAGER","ACCOUNTANT","AUDITOR"]);
export function projectRetailSaleHistory(row, role) {
  return {...row,cost_amount:COST_ROLES.has(role) ? row.cost_amount : null};
}

