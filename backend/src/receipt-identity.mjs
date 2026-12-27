// Receipt data is issued from scoped server records, never a browser-supplied
// seller identity, employee name, or tax claim. Do not export personal contacts,
// private IDs, governance evidence IDs, hints or submitted documents.
const text = (v,max=160) => typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g," ").trim().slice(0,max) || null : null;
const money = v => Number.isSafeInteger(v) && v >= 0 && v <= 1_000_000_000_000;
export function receiptIdentity(row, customerName, customerLinked, total, tendered) {
  if (!row || !text(row.staff_name) || !text(row.branch_name) || (customerLinked && !text(customerName))) throw new Error("receipt_identity_unavailable");
  const registered = row.incorporation_status === "REGISTERED" && row.incorporation_verified === 1;
  return {
    sellerName: registered ? text(row.registered_name) : null,
    registrationReference: registered && row.registration_reference_verified === 1 ? text(row.registration_reference,100) : null,
    registeredOffice: registered ? text(row.registered_office,240) : null,
    // ura_reference_hint is deliberately not a publishable full TIN.
    branchName:text(row.branch_name), branchAddress:text(row.branch_address,240),
    publicPhone:text(row.public_phone,32),
    staffName:text(row.staff_name), employeeNumber:text(row.employee_number,40),
    customerName:customerLinked ? text(customerName) : null,
    customerLinked:customerLinked === true,
    tenderedAmount:money(tendered) && tendered>=total ? tendered : null,
    changeAmount:money(tendered) && tendered>=total ? tendered-total : null
  };
}
export function projectReceiptIdentity(snapshot, total, linked) {
  if (!snapshot || snapshot.version !== 2 || !snapshot.identity || snapshot.totalAmount !== total) return null;
  const i=snapshot.identity;
  if (i.customerLinked !== linked || !text(i.staffName) || !text(i.branchName)) return null;
  const tendered=money(i.tenderedAmount) && i.tenderedAmount>=total && i.changeAmount===i.tenderedAmount-total;
  if (!tendered && (i.tenderedAmount !== null || i.changeAmount !== null)) return null;
  if ((!linked && i.customerName !== null) || (linked && !text(i.customerName))) return null;
  return {
    sellerName:text(i.sellerName), registrationReference:text(i.registrationReference,100),
    registeredOffice:text(i.registeredOffice,240), branchName:text(i.branchName),
    branchAddress:text(i.branchAddress,240), publicPhone:text(i.publicPhone,32), staffName:text(i.staffName),
    employeeNumber:text(i.employeeNumber,40), customerName:linked ? text(i.customerName) : null,
    tenderedAmount:tendered ? i.tenderedAmount : null, changeAmount:tendered ? i.changeAmount : null
  };
}
