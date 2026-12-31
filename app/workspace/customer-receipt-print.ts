// Only the server-created customer projection is printed. Never copy the staff
// dashboard, raw HTML, purchase lookup, or internal payment diagnostics.
export type CustomerReceipt = {
  reference:string; companyName:string; branchName:string; issuedAt:string;
  currency:"UGX"; paymentMethod:"CASH"; subtotal:number; discount:number; tax:number; total:number;
  items:{name:string;quantity:number;unitPrice:number;discount:number;total:number}[];
};

export function openReceiptPrintWindow():Window|null {
  const popup=window.open("", "_blank", "popup,width=440,height=720");
  if(!popup) return null;
  popup.opener=null;
  popup.document.title="Checking customer receipt";
  popup.document.body.textContent="Checking the current transaction before printing…";
  return popup;
}

// Never use a cached screen projection for a printable receipt. The same-origin
// authenticated BFF independently checks current access and receipt eligibility.
export async function fetchCurrentCustomerReceipt(
  companyId:string, branchId:string, reference:string, signal:AbortSignal,
  request:typeof fetch=fetch,
):Promise<CustomerReceipt|null> {
  const params=new URLSearchParams({companyId,branchId,view:"purchase-lookup",receipt:reference});
  const response=await request("/api/otyapoint/browser-views?"+params,{
    method:"GET",credentials:"same-origin",cache:"no-store",signal,
  });
  if(!response.ok || signal.aborted) return null;
  const {data}=await response.json();
  if(signal.aborted || data?.receiptNumber!==reference || data.saleStatus!=="COMPLETED" ||
    data.paymentState!=="CASH_RECORDED" || data.receiptStatus!=="ISSUED" ||
    data.paymentMethod!=="CASH" || data.customerReceipt?.reference!==reference ||
    data.customerReceipt?.total!==data.totalAmount) return null;
  return data.customerReceipt;
}

export function printCustomerReceipt(popup:Window,receipt:CustomerReceipt):boolean {
  if(popup.closed) return false;
  const doc=popup.document;
  doc.title="Otya customer receipt";
  const style=doc.createElement("style");
  style.textContent="@page{margin:8mm}body{font:13px system-ui,sans-serif;color:#111;background:#fff;margin:12px auto;padding:0 8px;max-width:76mm;overflow-wrap:anywhere}h1,h2,p{margin:4px 0}h1{font-size:18px}h2{font-size:14px}table{width:100%;border-collapse:collapse;margin:12px 0}td,th{text-align:left;padding:5px 2px;vertical-align:top;border-bottom:1px solid #bbb}td:last-child,th:last-child{text-align:right}tr{break-inside:avoid}footer{margin-top:12px;text-align:center}button{padding:8px;margin:12px 0}@media print{button{display:none}body{margin:0;padding:0;max-width:none}}";
  doc.head.append(style);
  const append=(parent:HTMLElement,tag:string,value:string)=>{const node=doc.createElement(tag);node.textContent=value;parent.append(node);return node;};
  const format=(amount:number)=>"UGX "+amount.toLocaleString("en-UG");
  const main=doc.createElement("main");doc.body.replaceChildren(main);
  append(main,"h1",receipt.companyName);append(main,"p",receipt.branchName);append(main,"h2","Customer receipt · Cash");
  append(main,"p",receipt.reference);
  const date=new Date(receipt.issuedAt.replace(" ","T")+(receipt.issuedAt.endsWith("Z")?"":"Z"));
  append(main,"p",date.toLocaleString("en-UG",{timeZone:"Africa/Kampala",dateStyle:"medium",timeStyle:"short"})+" EAT");
  const table=doc.createElement("table");main.append(table);
  const header=doc.createElement("tr");table.append(header);append(header,"th","Item / Qty");append(header,"th","Amount");
  for(const item of receipt.items){const tr=doc.createElement("tr");table.append(tr);const left=append(tr,"td",item.name);append(left,"div",`${item.quantity} × ${format(item.unitPrice)}`);if(item.discount>0)append(left,"div","Discount: "+format(item.discount));append(tr,"td",format(item.total));}
  append(main,"p","Subtotal: "+format(receipt.subtotal));
  if(receipt.discount>0)append(main,"p","Discount: "+format(receipt.discount));
  append(main,"p","Tax: "+format(receipt.tax));append(main,"h2","Total: "+format(receipt.total));
  append(main,"footer","Keep this receipt for your records. This is a customer copy, not a tax invoice or proof of electronic payment.");
  const print=append(doc.body,"button","Print receipt");print.setAttribute("type","button");print.addEventListener("click",()=>popup.print());
  popup.focus();popup.print();return true;
}

