import { customerReceiptDocument } from "./customer-receipt-document.mjs";

// Staff-only lookup. One SQLite statement gives a consistent view of sale,
// payments, reversal flags and historical lines (no live catalogue prices).
export const PURCHASE_LOOKUP_SQL = `
SELECT s.receipt_number,s.status,s.currency,s.total_amount,s.completed_at,
       s.branch_id,b.name AS branch_name,c.display_name AS company_name,
       s.subtotal_amount,s.discount_amount,s.tax_amount,
       CASE WHEN s.customer_id IS NULL THEN 0 ELSE 1 END AS customer_linked,
       r.issue_status AS receipt_status,r.receipt_number AS receipt_reference,
       r.currency AS receipt_currency,r.total_amount AS receipt_total,r.issued_at AS receipt_issued_at,
       r.receipt_snapshot_json AS receipt_snapshot,
       EXISTS (SELECT 1 FROM journal_entries j WHERE j.company_id=s.company_id
         AND j.branch_id=s.branch_id AND j.source_type='RETAIL_SALE' AND j.source_id=s.id
         AND j.status='POSTED' AND j.currency=s.currency) AS journal_posted,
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
JOIN companies c ON c.id=s.company_id
LEFT JOIN issued_receipts r ON r.company_id=s.company_id AND r.branch_id=s.branch_id
  AND r.source_type='SALE' AND r.source_id=s.id
WHERE s.company_id=?1 AND s.branch_id=?2 AND s.receipt_number=?3
LIMIT 1`;

export function normalizePurchaseReference(value) {
  if (typeof value !== "string") return null;
  const reference = value.trim();
  return /^[A-Za-z0-9._:-]{1,80}$/.test(reference) ? reference : null;
}

export function projectPurchaseLookup(row) {
  const lines = JSON.parse(row.lines);
  const payments = JSON.parse(row.payments);
  if (!Array.isArray(lines) || !Array.isArray(payments)) throw new Error("invalid_purchase_record");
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
    paymentState = payment.provider === "CASH" ? "CASH_RECORDED" : "ELECTRONIC_REVIEW";
  } else if (row.status === "COMPLETED") {
    paymentState = "RECORD_REVIEW";
  }
  return {
    receiptNumber: row.receipt_number, saleStatus: row.status, currency: row.currency,
    totalAmount: row.total_amount, completedAt: row.completed_at, branchName: row.branch_name,
    customerLinked: row.customer_linked === 1, receiptStatus: row.receipt_status || "NOT_ISSUED",
    paymentState, paymentMethod: payment?.provider || null,
    customerReceipt: customerReceiptDocument(row, paymentState),
    items: lines.map(l => ({ sku:l.sku,name:l.name,quantity:l.quantity,unitPrice:l.unitPrice,total:l.total })),
  };
}

