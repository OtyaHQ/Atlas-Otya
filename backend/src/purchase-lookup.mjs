import { projectReceiptIdentity } from "./receipt-identity.mjs";
// Staff-only lookup. One SQLite statement gives a consistent view of sale,
// payments, reversal flags and historical lines (no live catalogue prices).
export const PURCHASE_LOOKUP_SQL = `
SELECT s.id AS sale_id,s.receipt_number,s.status,s.currency,s.total_amount,s.subtotal_amount,s.discount_amount,s.tax_amount,s.completed_at,
       s.branch_id,b.name AS branch_name,
       (SELECT h.recorded_at FROM retail_handover_events h WHERE h.company_id=s.company_id AND h.sale_id=s.id
         AND h.branch_id=s.branch_id) AS handover_recorded_at,
       (SELECT MAX(e.recorded_at) FROM retail_pickup_events e WHERE e.company_id=s.company_id AND e.sale_id=s.id) AS last_pickup_at,
       (SELECT json_group_array(json_object('sku',sku,'quantity',quantity)) FROM
         (SELECT json_extract(i.value,'$.sku') AS sku,SUM(json_extract(i.value,'$.quantity')) AS quantity
         FROM retail_pickup_events e,json_each(e.items_json) i WHERE e.company_id=s.company_id AND e.sale_id=s.id GROUP BY json_extract(i.value,'$.sku'))) AS pickup_counts,
       (SELECT json_group_array(json_object('sku',sku,'quantity',quantity)) FROM
         (SELECT json_extract(i.value,'$.sku') AS sku,SUM(json_extract(i.value,'$.quantity')) AS quantity
         FROM retail_return_events e,json_each(e.items_json) i WHERE e.company_id=s.company_id AND e.sale_id=s.id GROUP BY json_extract(i.value,'$.sku'))) AS return_counts,
       (SELECT json_group_array(json_object('sku',l.sku_snapshot,'serial',u.serial,'collected',EXISTS(SELECT 1 FROM retail_pickup_serials ps WHERE ps.company_id=a.company_id AND ps.allocation_id=a.id),'returned',EXISTS(SELECT 1 FROM retail_return_serials rs WHERE rs.company_id=a.company_id AND rs.allocation_id=a.id)))
        FROM retail_serial_allocations a JOIN retail_serial_units u ON u.company_id=a.company_id AND u.id=a.unit_id
        JOIN sale_lines l ON l.company_id=a.company_id AND l.sale_id=a.sale_id AND l.product_id=u.product_id
        WHERE a.company_id=s.company_id AND a.sale_id=s.id) AS serial_allocations,
       CASE WHEN s.customer_id IS NULL THEN 0 ELSE 1 END AS customer_linked,
       (SELECT r.issue_status FROM issued_receipts r WHERE r.company_id=s.company_id
        AND r.branch_id=s.branch_id AND r.source_type='SALE' AND r.source_id=s.id) AS receipt_status,
       (SELECT r.receipt_snapshot_json FROM issued_receipts r WHERE r.company_id=s.company_id
         AND r.branch_id=s.branch_id AND r.source_type='SALE' AND r.source_id=s.id
         AND r.receipt_number=s.receipt_number AND r.receipt_kind='RETAIL_SALE' AND r.issue_status='ISSUED'
         AND r.currency=s.currency AND r.total_amount=s.total_amount) AS receipt_snapshot,
       EXISTS (SELECT 1 FROM issued_receipts r WHERE r.company_id=s.company_id
         AND r.branch_id=s.branch_id AND r.source_type='SALE' AND r.source_id=s.id
         AND r.receipt_kind='RETAIL_SALE' AND r.issue_status='ISSUED' AND r.receipt_number=s.receipt_number
         AND r.currency=s.currency AND r.total_amount=s.total_amount) AS receipt_matches,
       EXISTS (SELECT 1 FROM journal_entries j WHERE j.company_id=s.company_id
         AND j.branch_id=s.branch_id AND j.source_type='RETAIL_SALE' AND j.source_id=s.id
         AND j.status='POSTED' AND j.currency=s.currency) AS journal_posted,
       EXISTS (
         SELECT 1 FROM journal_entries j
         JOIN cash_sessions cs ON cs.company_id=s.company_id AND cs.id=s.cash_session_id
           AND cs.branch_id=s.branch_id
         JOIN cash_accounts ca ON ca.company_id=cs.company_id AND ca.id=cs.cash_account_id
           AND ca.branch_id=s.branch_id AND ca.work_area='RETAIL' AND ca.account_type='CASH_DRAWER'
           AND ca.currency=s.currency
         JOIN journal_lines jl ON jl.company_id=j.company_id AND jl.journal_entry_id=j.id
         JOIN ledger_accounts la ON la.company_id=jl.company_id AND la.id=jl.ledger_account_id
         WHERE j.company_id=s.company_id AND j.branch_id=s.branch_id AND j.source_type='RETAIL_SALE'
           AND j.source_id=s.id AND j.status='POSTED' AND j.currency=s.currency AND j.reverses_entry_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM journal_entries rev WHERE rev.company_id=j.company_id
             AND rev.reverses_entry_id=j.id AND rev.status='POSTED')
         GROUP BY j.id,ca.ledger_account_id
         HAVING SUM(jl.debit_amount)=SUM(jl.credit_amount)
           AND SUM(CASE WHEN jl.ledger_account_id=ca.ledger_account_id THEN jl.debit_amount ELSE 0 END)=s.total_amount
           AND SUM(CASE WHEN jl.ledger_account_id=ca.ledger_account_id THEN jl.credit_amount ELSE 0 END)=0
           AND SUM(CASE WHEN la.account_code='4000' THEN jl.credit_amount ELSE 0 END)=s.subtotal_amount-s.discount_amount
           AND SUM(CASE WHEN la.account_code='4000' THEN jl.debit_amount ELSE 0 END)=0
       ) AS cash_journal_matches,
       (SELECT json_group_array(json_object('sku',l.sku_snapshot,'name',l.name_snapshot,
           'quantity',l.quantity,'unitPrice',l.unit_price_amount,'total',l.line_total_amount))
        FROM sale_lines l WHERE l.company_id=s.company_id AND l.sale_id=s.id) AS lines,
       (SELECT json_group_array(json_object('provider',p.provider_code,'status',p.status,
           'amount',p.amount,'allocated',sp.allocated_amount,
           'matches',CASE WHEN p.branch_id=s.branch_id AND p.source_type='SALE'
             AND p.source_id=s.id AND p.operation_type='COLLECTION' AND p.currency=s.currency THEN 1 ELSE 0 END,
           'reversal',EXISTS (SELECT 1 FROM payment_reversals rev WHERE rev.company_id=p.company_id
             AND rev.payment_intent_id=p.id AND rev.status IN ('REQUESTED','PENDING','SUCCEEDED','UNKNOWN'))))
        FROM sale_payments sp JOIN payment_intents p ON p.company_id=sp.company_id AND p.id=sp.payment_intent_id
        WHERE sp.company_id=s.company_id AND sp.sale_id=s.id) AS payments
FROM sales s JOIN branches b ON b.company_id=s.company_id AND b.id=s.branch_id
WHERE s.company_id=?1 AND s.branch_id=?2 AND s.receipt_number=?3
LIMIT 1`;

export function normalizePurchaseReference(value) {
  if (typeof value !== "string") return null;
  const reference = value.trim();
  return /^[A-Za-z0-9._:-]{1,80}$/.test(reference) ? reference : null;
}

// SQL aggregate order is unspecified; compare a multiset including quantities,
// prices and historical labels. Linear work and no sort, no product substitution.
function sameReceiptItems(snapshotItems, saleItems) {
  if (!Array.isArray(snapshotItems) || snapshotItems.length !== saleItems.length) return false;
  const key = l => JSON.stringify([l.sku,l.name,l.quantity,l.unitPrice,l.total]);
  const counts = new Map();
  for (const item of saleItems) {
    const k=key(item); counts.set(k,(counts.get(k)||0)+1);
  }
  for (const item of snapshotItems) {
    if (!item || typeof item !== "object") return false;
    const k=key(item), n=counts.get(k)||0;
    if (!n) return false;
    if (n===1) counts.delete(k); else counts.set(k,n-1);
  }
  return counts.size===0;
}

export function projectPurchaseLookup(row) {
  const lines = JSON.parse(row.lines);
  const payments = JSON.parse(row.payments);
  if (!Array.isArray(lines) || !Array.isArray(payments)) throw new Error("invalid_purchase_record");
  const pickupCounts=JSON.parse(row.pickup_counts||"[]");
  const allocations=JSON.parse(row.serial_allocations||"[]");
  const returnCounts=JSON.parse(row.return_counts||"[]");
  if(!Array.isArray(pickupCounts)||!Array.isArray(allocations))throw new Error("invalid_fulfillment_record");
  const payment = payments.length === 1 ? payments[0] : null;
  let paymentState = "NOT_CONFIRMED";
  if (["VOIDED","REFUNDED","PARTIALLY_REFUNDED"].includes(row.status) || row.receipt_status === "VOIDED"
      || payments.some(p => p.reversal === 1 || p.status === "REVERSED")) {
    paymentState = "REVERSAL_REVIEW";
  } else if (row.status === "COMPLETED" && row.completed_at && row.currency === "UGX"
      && Number.isSafeInteger(row.total_amount) && row.total_amount > 0 && row.journal_posted === 1
      && lines.length > 0 && payment && payment.matches === 1 && payment.status === "SUCCEEDED"
      && payment.amount === row.total_amount && payment.allocated === row.total_amount) {
    // Cash represents a posted staff collection, not independent proof of
    // physical notes. Electronic SUCCEEDED alone is NOT merchant verification.
    paymentState = payment.provider === "CASH" ? (row.cash_journal_matches === 1 ? "CASH_RECORDED" : "RECORD_REVIEW") : "ELECTRONIC_REVIEW";
  } else if (row.status === "COMPLETED") {
    paymentState = "RECORD_REVIEW";
  }
  // A printable copy needs a matching immutable issued receipt and coherent
  // historical amounts. A cash journal by itself does not establish issuance.
  const amounts = [row.subtotal_amount,row.discount_amount,row.tax_amount,row.total_amount];
  const validAmounts = amounts.every(x => Number.isSafeInteger(x) && x >= 0)
    && row.discount_amount <= row.subtotal_amount
    && row.subtotal_amount - row.discount_amount + row.tax_amount === row.total_amount;
  const validLines = lines.length > 0 && lines.every(l =>
    typeof l.sku === "string" && typeof l.name === "string" &&
    Number.isSafeInteger(l.quantity) && l.quantity > 0 &&
    Number.isSafeInteger(l.unitPrice) && l.unitPrice >= 0 &&
    Number.isSafeInteger(l.total) && l.total >= 0 &&
    Number.isSafeInteger(l.quantity * l.unitPrice) && l.total <= l.quantity * l.unitPrice)
    && lines.reduce((sum,l)=>sum+l.total,0) === row.subtotal_amount-row.discount_amount
    && lines.reduce((sum,l)=>sum+l.quantity*l.unitPrice,0) === row.subtotal_amount;
  const eligible = paymentState === "CASH_RECORDED"
    && row.receipt_status === "ISSUED" && row.receipt_matches === 1 && validAmounts && validLines;
  let receiptDetails=null;
  // Compare the entire versioned historical snapshot with the authoritative sale
  // before permitting a copy. Never reconstruct old or malformed receipts.
  if (eligible && typeof row.receipt_snapshot === "string") {
    try {
      const snapshot=JSON.parse(row.receipt_snapshot);
      if (snapshot?.version===2 && snapshot.receiptNumber===row.receipt_number &&
          snapshot.currency===row.currency && snapshot.paymentMethod==="CASH" &&
          snapshot.subtotalAmount===row.subtotal_amount && snapshot.discountAmount===row.discount_amount &&
          snapshot.taxAmount===row.tax_amount && snapshot.totalAmount===row.total_amount &&
          sameReceiptItems(snapshot.items,lines) &&
          snapshot.items.every(item=>{
            const expected=allocations.filter(a=>a.sku===item.sku).map(a=>a.serial).sort();
            const actual=item.serials===undefined?[]:item.serials;
            return Array.isArray(actual)&&JSON.stringify([...actual].sort())===JSON.stringify(expected);
          })) {
        receiptDetails=projectReceiptIdentity(snapshot,row.total_amount,row.customer_linked===1);
      }
    } catch { /* malformed snapshots cannot be printed */ }
  }
  const sold=new Map();
  for(const l of lines)sold.set(l.sku,(sold.get(l.sku)||0)+l.quantity);
  const fulfillment=[...sold].map(([sku,quantity])=>{
    const collected=row.handover_recorded_at?quantity:(pickupCounts.find(x=>x.sku===sku)?.quantity||0);
    const serials=allocations.filter(x=>x.sku===sku);
    return {sku,quantity,collected,remaining:quantity-collected,serials:serials.map(x=>({serial:x.serial,collected:x.collected===1}))};
  });
  const validFulfillment=fulfillment.length>0 && pickupCounts.every(x=>sold.has(x.sku)) && allocations.every(x=>sold.has(x.sku)) && new Set(allocations.map(x=>x.serial)).size===allocations.length && fulfillment.every(x=>Number.isSafeInteger(x.collected)&&x.collected>=0&&x.remaining>=0&&
    (x.serials.length===0||(x.serials.length===x.quantity&&x.serials.filter(a=>a.collected).length===x.collected)));
  const returnItems=fulfillment.map(item=>{
    const returned=returnCounts.find(x=>x.sku===item.sku)?.quantity||0;
    const units=allocations.filter(x=>x.sku===item.sku&&x.collected===1);
    return {sku:item.sku,quantity:item.collected,collected:returned,remaining:item.collected-returned,
      serials:units.map(u=>({serial:u.serial,collected:u.returned===1}))};
  });
  const validReturns=validFulfillment&&Array.isArray(returnCounts)&&returnCounts.every(x=>sold.has(x.sku))&&returnItems.every(x=>Number.isSafeInteger(x.collected)&&x.collected>=0&&x.remaining>=0&&(x.serials.length===0||x.serials.filter(u=>u.collected).length===x.collected));
  const cashReceiptPrintable = receiptDetails !== null;
  const pickupStatus=!validFulfillment?"REVIEW":fulfillment.every(x=>x.remaining===0)?"COMPLETE":fulfillment.some(x=>x.collected>0)?"PARTIAL":"NOT_RECORDED";
  return {
    receiptNumber: row.receipt_number, saleStatus: row.status, currency: row.currency,
    totalAmount: row.total_amount, completedAt: row.completed_at, branchName: row.branch_name,
    customerLinked: row.customer_linked === 1, receiptStatus: row.receipt_status || "NOT_ISSUED",
    paymentState, paymentMethod: payment?.provider || null,
    subtotalAmount: row.subtotal_amount, discountAmount: row.discount_amount, taxAmount: row.tax_amount,
    cashReceiptPrintable, receiptDetails, handoverRecordedAt: row.handover_recorded_at || null,
    pickupStatus, pickupItems:validFulfillment?fulfillment:[], lastPickupAt:row.last_pickup_at||row.handover_recorded_at||null,
    returnItems:validReturns?returnItems:[],
    items: lines.map(l => ({ sku:l.sku,name:l.name,quantity:l.quantity,unitPrice:l.unitPrice,total:l.total })),
  };
}

