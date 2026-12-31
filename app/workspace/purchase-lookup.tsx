"use client";

import { useEffect, useState } from "react";
import RetailCheckout from "./retail-checkout";
import { printCustomerReceipt, type CustomerReceipt } from "./customer-receipt-print";

type Branch = { id: string; name: string };
type Purchase = {
  receiptNumber:string; saleStatus:string; totalAmount:number; currency:string; branchName:string;
  completedAt:string|null; customerLinked:boolean; receiptStatus:string; paymentState:string; paymentMethod:string|null;
  customerReceipt?:CustomerReceipt|null;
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

export default function PurchaseLookup({ companyId, branches, defaultBranch, canCheckout=false }: { companyId:string; branches:Branch[]; defaultBranch?:string|null; canCheckout?:boolean }) {
  const [selected,setSelected] = useState("");
  const branch = branches.some(b=>b.id===selected) ? selected : branches.find(b=>b.id===defaultBranch)?.id || (branches.length===1 ? branches[0].id : "");
  const [reference,setReference] = useState("");
  const [printMessage,setPrintMessage] = useState("");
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
    setPrintMessage("");
    setQuery(old=>({branch,receipt:receipt.trim(),revision:(old?.revision||0)+1}));
  }
  const p=visible?.purchase;
  return <section className="panel">
    <div className="panel-head"><div><h2>Purchase verification</h2><p>Check Otya sale and payment records directly, not customer screenshots.</p></div></div>
    <form className="toolbar atlas-workspace-form" onSubmit={event=>{event.preventDefault();if(reference.trim())lookup(reference);}}>
      <div className="field"><label htmlFor="purchase-branch">Branch</label>
      <select className="input" id="purchase-branch" value={branch} onChange={event=>{setSelected(event.target.value);setQuery(null);setResult(null);setReference("");}}>
        <option value="">Select branch</option>{branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
      </select></div>
      <div className="field atlas-search-field"><label htmlFor="purchase-reference">Receipt reference</label>
      <input className="input" id="purchase-reference" value={reference} onChange={event=>{setReference(event.target.value);setQuery(null);setResult(null);}} maxLength={80} placeholder="OTY-…" /></div>
      <button className="button" type="submit" disabled={!branch||!reference.trim()}>Verify purchase</button>
      <button className="button" type="button" disabled={!branch} onClick={()=>{setReference("");lookup("");}}>Recent sales</button>
    </form>
    {canCheckout&&branch&&<RetailCheckout key={companyId+":"+branch} companyId={companyId} branchId={branch} onIssued={(receipt,issuedBranch)=>{
      if(issuedBranch!==branch) {setSelected(issuedBranch);setQuery(null);setResult(null);}
      setReference(receipt);setPrintMessage("");setQuery(old=>({branch:issuedBranch,receipt,revision:(old?.revision||0)+1}));
    }}/>}
    {active&&!visible&&<p role="status">Checking current records…</p>}
    {visible?.error&&<p role="alert">{visible.error}</p>}
    {visible?.recent&&<div><p>{visible.recent.length ? "Select a recent receipt to verify its payment." : "No recent sales in this branch."}</p>
      <div className="table-wrap" tabIndex={0} role="region" aria-label="Recent sales"><table><thead><tr><th>Receipt</th><th>Recorded at</th><th>Sale status</th><th>Total</th></tr></thead><tbody>
      {visible.recent.map(r=><tr key={r.receiptNumber}><td><button className="button" onClick={()=>{setReference(r.receiptNumber);lookup(r.receiptNumber);}}>{r.receiptNumber}</button></td><td>{r.createdAt}</td><td>{r.saleStatus}</td><td>{money(r.totalAmount)}</td></tr>)}
      </tbody></table></div></div>}
    {p&&<article>
      <h3>{p.receiptNumber} · {money(p.totalAmount)}</h3>
      <p role="status"><strong>{states[p.paymentState] || states.NOT_CONFIRMED}</strong></p>
      <p>{p.branchName} · {p.saleStatus} · {p.paymentMethod || "No payment recorded"}</p>
      <p>{p.customerLinked?"Customer account linked":"Walk-in / no customer account linked"} · Receipt record: {p.receiptStatus}</p>
      {p.completedAt&&<p>Completed: {p.completedAt}</p>}
      <div className="table-wrap" tabIndex={0} role="region" aria-label="Purchased items"><table><thead><tr><th>Product</th><th>SKU</th><th>Qty</th><th>Unit price</th><th>Total</th></tr></thead><tbody>
        {p.items.map((item,i)=><tr key={item.sku+":"+i}><td>{item.name}</td><td>{item.sku}</td><td>{item.quantity}</td><td>{money(item.unitPrice)}</td><td>{money(item.total)}</td></tr>)}
      </tbody></table></div>
      {p.customerReceipt && <div>
        <button className="button" type="button" onClick={()=>{setPrintMessage("");try{if(!printCustomerReceipt(p.customerReceipt!))setPrintMessage("Allow the receipt print window and try again.");}catch{setPrintMessage("Receipt printing is unavailable. Try again.");}}}>Print customer receipt</button>
        {printMessage&&<p role="alert">{printMessage}</p>}
      </div>}
      {!p.customerReceipt&&<p>Customer print is unavailable until the issued cash receipt and supporting records agree.</p>}
      <p>Goods collection and bank settlement are not established by this lookup. Never use a customer PIN, SMS or screenshot to mark an electronic payment received.</p>
    </article>}
  </section>;
}



