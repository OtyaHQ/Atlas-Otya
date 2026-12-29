// Customer-facing projection of an immutable, issued cash receipt. No staff,
// customer, payment-provider or inventory-cost identifiers cross this boundary.
const money = value => Number.isSafeInteger(value) && value >= 0;
const boundedText = (value, max) => typeof value === "string" && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
const timestamp = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z)?$/.test(value) && Number.isFinite(Date.parse(value.replace(" ","T") + (value.endsWith("Z") ? "" : "Z")));

export function customerReceiptDocument(row, paymentState) {
  if (paymentState !== "CASH_RECORDED" || row.status !== "COMPLETED" || row.receipt_status !== "ISSUED" ||
      row.currency !== "UGX" || row.receipt_currency !== row.currency || row.receipt_reference !== row.receipt_number ||
      row.receipt_total !== row.total_amount || !money(row.total_amount) || row.total_amount === 0 ||
      !boundedText(row.company_name,160) || !boundedText(row.branch_name,160) || !boundedText(row.receipt_number,80) ||
      !timestamp(row.receipt_issued_at) || !timestamp(row.completed_at) ||
      typeof row.receipt_snapshot !== "string" || row.receipt_snapshot.length > 65536) return null;
  let snapshot;
  try { snapshot = JSON.parse(row.receipt_snapshot); } catch { return null; }
  if (!snapshot || snapshot.version !== 1 || snapshot.receiptNumber !== row.receipt_number || snapshot.currency !== "UGX" ||
      snapshot.paymentMethod !== "CASH" || ![snapshot.subtotalAmount,snapshot.discountAmount,snapshot.taxAmount,snapshot.totalAmount].every(money) ||
      snapshot.subtotalAmount !== row.subtotal_amount || snapshot.discountAmount !== row.discount_amount ||
      snapshot.taxAmount !== row.tax_amount || snapshot.totalAmount !== row.total_amount ||
      snapshot.subtotalAmount - snapshot.discountAmount + snapshot.taxAmount !== snapshot.totalAmount ||
      !Array.isArray(snapshot.lines) || snapshot.lines.length === 0 || snapshot.lines.length > 200) return null;
  let historical;
  try { historical=JSON.parse(row.lines); } catch { return null; }
  if (!Array.isArray(historical) || historical.length !== snapshot.lines.length) return null;
  const identity = (name,quantity,unitPrice,total) => JSON.stringify([name,quantity,unitPrice,total]);
  const expected = historical.map(line=>identity(line?.name,line?.quantity,line?.unitPrice,line?.total)).sort();
  let subtotal = 0, discounts = 0;
  const items = [];
  for (const line of snapshot.lines) {
    if (!line || !boundedText(line.name,300) || !Number.isSafeInteger(line.quantity) || line.quantity < 1 ||
        ![line.unitPriceAmount,line.discountAmount,line.lineTotalAmount].every(money)) return null;
    const gross = line.quantity * line.unitPriceAmount;
    if (!money(gross) || line.discountAmount > gross || gross - line.discountAmount !== line.lineTotalAmount) return null;
    subtotal += gross; discounts += line.discountAmount;
    if (!money(subtotal) || !money(discounts)) return null;
    items.push({name:line.name,quantity:line.quantity,unitPrice:line.unitPriceAmount,discount:line.discountAmount,total:line.lineTotalAmount});
  }
  if (subtotal !== snapshot.subtotalAmount || discounts !== snapshot.discountAmount ||
      items.map(line=>identity(line.name,line.quantity,line.unitPrice,line.total)).sort().some((v,i)=>v!==expected[i])) return null;
  return {reference:row.receipt_number,companyName:row.company_name,branchName:row.branch_name,issuedAt:row.receipt_issued_at,
    currency:"UGX",paymentMethod:"CASH",subtotal:snapshot.subtotalAmount,discount:snapshot.discountAmount,tax:snapshot.taxAmount,total:snapshot.totalAmount,items};
}
