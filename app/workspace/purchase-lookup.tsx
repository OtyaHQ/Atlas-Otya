"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

type Branch = { id: string; name: string };
type ReceiptDetails = {
  sellerName:string|null; registrationReference:string|null; registeredOffice:string|null;
  branchName:string|null; branchAddress:string|null; publicPhone:string|null;
  staffName:string|null; employeeNumber:string|null; customerName:string|null;
  tenderedAmount:number|null; changeAmount:number|null;
};
type PickupItem = {sku:string;quantity:number;collected:number;remaining:number;serials:{serial:string;collected:boolean}[]};
type Purchase = {
  receiptNumber:string; saleStatus:string; totalAmount:number; currency:string; branchName:string;
  subtotalAmount:number; discountAmount:number; taxAmount:number; cashReceiptPrintable:boolean; receiptDetails?:ReceiptDetails|null; handoverRecordedAt?:string|null; pickupStatus?:string; pickupItems?:PickupItem[]; lastPickupAt?:string|null; pickupAllowed?:boolean; returnItems?:PickupItem[]; returnAllowed?:boolean;
  completedAt:string|null; customerLinked:boolean; receiptStatus:string; paymentState:string; paymentMethod:string|null;
  items:{sku:string;name:string;quantity:number;unitPrice:number;total:number}[];
};
type Recent = {receiptNumber:string;saleStatus:string;totalAmount:number;createdAt:string};
type Query = { branch:string; receipt:string; revision:number };
const money = (amount:number) => "UGX " + amount.toLocaleString("en-UG");
const states:Record<string,string> = {
  CASH_RECORDED:"Cash collection posted — reconcile with the cash drawer.",
  ELECTRONIC_REVIEW:"Electronic payment recorded — independent merchant confirmation is required.",
  REVERSAL_REVIEW:"Reversal, refund or void recorded — review before releasing goods.",
  RECORD_REVIEW:"Sale marked complete but supporting records do not match — review required.",
  NOT_CONFIRMED:"Payment not confirmed — do not release goods on this basis.",
};

export default function PurchaseLookup({ companyId, branches, defaultBranch }: { companyId:string; branches:Branch[]; defaultBranch?:string|null }) {
  const [selected,setSelected] = useState("");
  const branch = branches.some(b=>b.id===selected) ? selected : branches.find(b=>b.id===defaultBranch)?.id || (branches.length===1 ? branches[0].id : "");
  const [reference,setReference] = useState("");
  const [query,setQuery] = useState<Query|null>(null);
  const [result,setResult] = useState<{query:Query;purchase?:Purchase;recent?:Recent[];error?:string}|null>(null);
  const active = query?.branch===branch ? query : null;
  const visible = result?.query===active ? result : null;
  useEffect(()=>{
    if (!active) return;
    const controller = new AbortController();
    const timer=window.setTimeout(()=>{controller.abort();setResult({query:active,error:"Request timed out. Try again."});},12000);
    const params=new URLSearchParams({companyId,branchId:active.branch,view:active.receipt ? "purchase-lookup" : "recent-purchases"});
    if(active.receipt) params.set("receipt",active.receipt);
    void (async()=>{
      try {
        const response=await fetch("/api/otyapoint/browser-views?"+params,{credentials:"same-origin",cache:"no-store",signal:controller.signal});
        if(!response.ok) {
          if(!controller.signal.aborted) setResult({query:active,error:response.status===404?"No matching purchase in this branch.":response.status===403?"You do not have retail access for this branch.":"Purchase records are unavailable. Try again."});
          return;
        }
        const body=await response.json();
        if(active.receipt ? !body?.data || !Array.isArray(body.data.items) || body.data.receiptNumber!==active.receipt : !Array.isArray(body?.data)) throw new Error("invalid_purchase");
        if(!controller.signal.aborted) setResult(active.receipt?{query:active,purchase:body.data}:{query:active,recent:body.data});
      } catch {if(!controller.signal.aborted) setResult({query:active,error:"Purchase records are unavailable. Try again."});}
      finally {window.clearTimeout(timer);}
    })();
    return ()=>{window.clearTimeout(timer);controller.abort();};
  },[active,companyId]);
  function lookup(receipt:string) {
    if(!branch) return;
    setResult(null);
    setQuery(old=>({branch,receipt:receipt.trim(),revision:(old?.revision||0)+1}));
  }
  const p=visible?.purchase;
  const printable = p?.cashReceiptPrintable === true && p.paymentState === "CASH_RECORDED" &&
    p.receiptStatus === "ISSUED" && p.saleStatus === "COMPLETED" && p.currency === "UGX" && !!p.receiptDetails?.staffName && !!p.receiptDetails?.branchName;
  const receipt = printable && p ? <CashReceipt purchase={p}/> : null;
  return <section className="panel">
    <div className="panel-head"><div><h2>Purchase verification</h2><p>Check Otya sale and payment records directly, not customer screenshots.</p></div></div>
    <form className="atlas-purchase-search" onSubmit={event=>{event.preventDefault();if(reference.trim())lookup(reference);}}>
      <div className="field"><label htmlFor="purchase-branch">Branch</label>
      <select id="purchase-branch" value={branch} onChange={event=>{setSelected(event.target.value);setQuery(null);setResult(null);setReference("");}}>
        <option value="">Select branch</option>{branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
      </select></div>
      <div className="field"><label htmlFor="purchase-reference">Receipt reference</label>
      <input id="purchase-reference" value={reference} onChange={event=>{setReference(event.target.value);setQuery(null);setResult(null);}} maxLength={80} placeholder="OTY-…" /></div>
      <button className="button atlas-primary" type="submit" disabled={!branch||!reference.trim()}>Verify purchase</button>
      <button className="button" type="button" disabled={!branch} onClick={()=>{setReference("");lookup("");}}>Recent sales</button>
    </form>
    {active&&!visible&&<p role="status">Checking current records…</p>}
    {visible?.error&&<p role="alert">{visible.error}</p>}
    {visible?.recent&&<div><p>{visible.recent.length ? "Select a recent receipt to verify its payment." : "No recent sales in this branch."}</p>
      <div className="table-wrap" tabIndex={0} role="region" aria-label="Recent sales"><table><thead><tr><th>Receipt</th><th>Recorded at</th><th>Sale status</th><th>Total</th></tr></thead><tbody>
      {visible.recent.map(r=><tr key={r.receiptNumber}><td><button className="button" onClick={()=>{setReference(r.receiptNumber);lookup(r.receiptNumber);}}>{r.receiptNumber}</button></td><td>{r.createdAt}</td><td>{r.saleStatus}</td><td>{money(r.totalAmount)}</td></tr>)}
      </tbody></table></div></div>}
    {p&&<div className="atlas-purchase-detail">
      <article className="atlas-transaction">
        <div className="atlas-transaction-heading"><div><p>Retail sale · {p.branchName}</p><h3>{p.receiptNumber}</h3></div><div><p>Recorded total</p><strong className="atlas-transaction-total">{money(p.totalAmount)}</strong></div></div>
        <div className="atlas-purchase-statuses">
          <div><span>Sale</span><strong>{p.saleStatus}</strong></div>
          <div><span>Payment</span><strong>{p.paymentState === "CASH_RECORDED" ? "Cash posted" : "Review records"}</strong></div>
          <div><span>Receipt</span><strong>{p.receiptStatus}</strong></div>
          <div><span>Goods handover</span><strong>{p.pickupStatus === "COMPLETE" ? "Complete" : p.pickupStatus === "PARTIAL" ? "Partial pickup" : p.pickupStatus === "REVIEW" ? "Review required" : "Not recorded"}</strong></div>
          <div><span>Settlement</span><strong>Not established</strong></div>
        </div>
        <p role="status"><strong>{states[p.paymentState] || states.NOT_CONFIRMED}</strong></p>
        <p>{p.customerLinked?"Customer account linked":"Walk-in / no customer account linked"} · {p.paymentMethod || "No payment recorded"}</p>
        {p.completedAt&&<p>Completed: {p.completedAt}</p>}
        <div className="table-wrap" tabIndex={0} role="region" aria-label="Purchased items"><table><thead><tr><th>Product</th><th>SKU</th><th>Qty</th><th>Unit price</th><th>Total</th></tr></thead><tbody>
          {p.items.map((item,i)=><tr key={item.sku+":"+i}><td>{item.name}</td><td>{item.sku}</td><td>{item.quantity}</td><td>{money(item.unitPrice)}</td><td>{money(item.total)}</td></tr>)}
        </tbody></table></div>
        {!!p.pickupItems?.length && <div className="table-wrap"><table><thead><tr><th>SKU</th><th>Purchased</th><th>Collected</th><th>Remaining</th></tr></thead><tbody>{p.pickupItems.map(item=><tr key={item.sku}><td>{item.sku}</td><td>{item.quantity}</td><td>{item.collected}</td><td>{item.remaining}</td></tr>)}</tbody></table></div>}
        {p.pickupAllowed===true && <PickupForm key={branch+":"+p.receiptNumber+":"+active?.revision} purchase={p} companyId={companyId} branchId={branch} onRecorded={()=>lookup(p.receiptNumber)}/>}
        {!!p.returnItems?.some(x=>x.quantity>0) && <div className="table-wrap"><table><thead><tr><th>SKU</th><th>Collected</th><th>Received for inspection</th><th>Returnable</th></tr></thead><tbody>{p.returnItems.filter(x=>x.quantity>0).map(item=><tr key={item.sku}><td>{item.sku}</td><td>{item.quantity}</td><td>{item.collected}</td><td>{item.remaining}</td></tr>)}</tbody></table></div>}
        {p.returnAllowed===true && <PickupForm mode="return" key={"return:"+branch+":"+p.receiptNumber+":"+active?.revision} purchase={p} companyId={companyId} branchId={branch} onRecorded={()=>lookup(p.receiptNumber)}/>}

        <p>{p.lastPickupAt ? "Most recent staff pickup acknowledgement: "+p.lastPickupAt+"." : "No goods handover recorded."} Bank settlement is not established by this lookup. Never use a customer PIN, SMS or screenshot to mark an electronic payment received.</p>
      </article>
      <aside className="atlas-receipt-panel">
        <h3>Customer receipt</h3>
        {receipt ? <>
          {receipt}
          <div className="atlas-receipt-actions">
            <button type="button" className="button atlas-primary" onClick={()=>window.print()}>Print receipt copy</button>
            <button type="button" className="button" onClick={()=>lookup(p.receiptNumber)}>Refresh records</button>
          </div>
          <p>Print or save as PDF using the browser. Refresh before printing if the transaction could have changed. A copy does not create another sale or verify settlement.</p>
          {typeof document !== "undefined" && createPortal(<div className="atlas-print-receipt">{receipt}</div>,document.body)}
        </> : <p>A printable cash receipt requires a matching issued receipt and confirmed cash posting. Review older, incomplete or reversed transactions.</p>}
      </aside>
    </div>}
  </section>;
}


function PickupForm({purchase,companyId,branchId,onRecorded,mode="pickup"}:{purchase:Purchase;companyId:string;branchId:string;onRecorded:()=>void;mode?:"pickup"|"return"}) {
  const [values,setValues]=useState<Record<string,string>>({});
  const [confirmed,setConfirmed]=useState(false);
  const [reason,setReason]=useState("");
  const isReturn=mode==="return";
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const [retry,setRetry]=useState(false);
  const pending=useRef<{key:string;body:string}|null>(null);
  const lock=useRef(false);
  const available=((isReturn?purchase.returnItems:purchase.pickupItems)||[]).filter(x=>x.remaining>0);
  const items=available.flatMap<{sku:string;quantity:number;serials?:string[]}>(item=>{
    const value=(values[item.sku]||"").trim();
    if(!value)return [];
    if(item.serials.length) {
      const serials=value.split(/[\s,]+/).map(v=>v.toUpperCase());
      return [{sku:item.sku,quantity:serials.length,serials}];
    }
    return [{sku:item.sku,quantity:Number(value)}];
  });
  const valid=(!isReturn||!!reason)&&items.length>0&&items.every(item=>{
    const record=available.find(x=>x.sku===item.sku);
    if(!record||!Number.isSafeInteger(item.quantity)||item.quantity<1||item.quantity>record.remaining)return false;
    if("serials" in item && item.serials)return new Set(item.serials).size===item.serials.length&&item.serials.every(serial=>record.serials.some(x=>x.serial===serial&&!x.collected));
    return !record.serials.length;
  });
  async function submit() {
    if(lock.current||(!pending.current&&(!confirmed||!valid)))return;
    lock.current=true;setBusy(true);setMessage("");
    pending.current=pending.current||{key:crypto.randomUUID(),body:JSON.stringify(isReturn?{receipt:purchase.receiptNumber,confirmPhysicalReturn:true,reason,items}:{receipt:purchase.receiptNumber,confirmPhysicalHandover:true,items})};
    try{
      const params=new URLSearchParams({view:mode,companyId,branchId});
      const response=await fetch("/api/otyapoint/browser-views?"+params,{method:"POST",credentials:"same-origin",cache:"no-store",
        headers:{"content-type":"application/json","idempotency-key":pending.current.key},body:pending.current.body,signal:AbortSignal.timeout(12000)});
      if(response.ok){
        const result=await response.json();
        if(result?.data?.receiptNumber!==purchase.receiptNumber||(isReturn?result?.data?.status!=="RECEIVED_FOR_INSPECTION":result?.data?.kind!=="STAFF_PICKUP_ACKNOWLEDGEMENT"))throw new Error("invalid_pickup_response");
        pending.current=null;onRecorded();return;
      }
      if(response.status>=500){setRetry(true);setMessage("Confirmation unavailable. Retry this same acknowledgement, or refresh and review the recorded quantities.");return;}
      pending.current=null;setRetry(false);setConfirmed(false);setMessage("Record was not confirmed. Refresh the purchase and review its quantities and serials.");
    }catch{setRetry(true);setMessage("Confirmation unavailable. Retry the same acknowledgement before recording another pickup.");}
    finally{lock.current=false;setBusy(false);}
  }
  return <form className="atlas-pickup-form" onSubmit={e=>{e.preventDefault();void submit();}}>
    <h4>{isReturn?"Receive return for inspection":"Record goods pickup"}</h4>
    <p>{isReturn?"Receive only items previously collected. This does not issue a refund or restore sellable inventory.":"Enter the quantity physically collected, or the serial numbers verified on the units. Payment is not posted again."}</p>
    {available.map(item=><div className="field" key={item.sku}><label>{item.sku} · {item.remaining} remaining
      {item.serials.length ? <input disabled={busy||retry} value={values[item.sku]||""} onChange={e=>setValues(v=>({...v,[item.sku]:e.target.value}))} placeholder="Scan or type serials, separated by spaces" maxLength={2700} /> :
      <input type="number" min="0" max={item.remaining} step="1" disabled={busy||retry} value={values[item.sku]||""} onChange={e=>setValues(v=>({...v,[item.sku]:e.target.value}))}/>}</label>
      {!!item.serials.length&&<small>{isReturn?"Collected, not returned:":"Allocated, not collected:"} {item.serials.filter(x=>!x.collected).map(x=>x.serial).join(", ")}</small>}</div>)}
    {isReturn&&<label>Return reason <select disabled={busy||retry} value={reason} onChange={e=>setReason(e.target.value)} required><option value="">Select reason</option><option value="DEFECTIVE">Defective</option><option value="WRONG_ITEM">Wrong item</option><option value="CUSTOMER_REQUEST">Customer request</option><option value="WARRANTY_REVIEW">Warranty review</option><option value="OTHER">Other</option></select></label>}
    <label><input type="checkbox" checked={confirmed} disabled={busy||retry} onChange={e=>setConfirmed(e.target.checked)}/> {isReturn?"I confirm these items have physically been received for inspection.":"I confirm these items have been physically handed over."}</label>
    {message&&<p role="alert">{message}</p>}
    <button className="button atlas-primary" type="submit" disabled={busy||(!retry&&(!confirmed||!valid))}>{busy?"Recording…":retry?"Retry same record":isReturn?"Record return intake":"Record pickup"}</button>
  </form>;
}

// Customer-safe receipt: no internal costs, staff identity, contact details,
// verification token, secret, or claim of fiscalisation. Browser print is a
// historical copy, not an audited printer success.
function CashReceipt({purchase:p}:{purchase:Purchase}) {
  const d=p.receiptDetails;
  return <div className="atlas-receipt">
    <div className="atlas-receipt-watermark" aria-hidden="true">OTYA</div>
    <header><strong>Otya</strong>
      {d?.sellerName&&<span>{d.sellerName}</span>}
      {d?.registrationReference&&<span>Registration reference: {d.registrationReference}</span>}
      {d?.registeredOffice&&<span>Registered office: {d.registeredOffice}</span>}
      <span>{d?.branchName || p.branchName} · Uganda</span>
      {d?.branchAddress&&<span>{d.branchAddress}</span>}
      {d?.publicPhone&&<span>Branch contact: {d.publicPhone}</span>}
    </header>
    <div className="atlas-receipt-rule"/>
    <h4>Cash receipt · copy</h4>
    <p>Reference: <strong>{p.receiptNumber}</strong></p>
    <p>Recorded: {p.completedAt}</p>
    <p>Customer: {d?.customerName || (p.customerLinked ? "Linked customer (name not recorded on receipt)" : "Walk-in customer")}</p>
    <p>Served by: {d?.staffName || "Not captured on this historical receipt"}{d?.employeeNumber ? " · "+d.employeeNumber : ""}</p>
    <div className="atlas-receipt-rule"/>
    <div className="atlas-receipt-lines">
      {p.items.map((item,index)=><div className="atlas-receipt-line" key={item.sku+":"+index}><div><strong>{item.name}</strong><span>{item.quantity} × {money(item.unitPrice)} · {item.sku}</span>{p.pickupItems?.find(x=>x.sku===item.sku)?.serials.map(unit=><span key={unit.serial}>Serial: {unit.serial}</span>)}</div><strong>{money(item.total)}</strong></div>)}
    </div>
    <div className="atlas-receipt-rule"/>
    <dl><div><dt>Subtotal</dt><dd>{money(p.subtotalAmount)}</dd></div><div><dt>Discount</dt><dd>{money(p.discountAmount)}</dd></div><div><dt>Recorded tax</dt><dd>{money(p.taxAmount)}</dd></div><div className="atlas-receipt-total"><dt>Cash recorded</dt><dd>{money(p.totalAmount)}</dd></div>
    {typeof d?.tenderedAmount==="number"&&typeof d?.changeAmount==="number"&&<><div><dt>Cash tendered</dt><dd>{money(d.tenderedAmount)}</dd></div><div><dt>Change</dt><dd>{money(d.changeAmount)}</dd></div></>}
    </dl>
    <p className="atlas-receipt-note">Otya transaction receipt copy. Not an EFRIS fiscal document. Keep for purchase support; current status requires Atlas verification.</p>
  </div>;
}
