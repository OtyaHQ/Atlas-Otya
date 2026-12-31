"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import RetailCheckout from "./retail-checkout";
import { fetchCurrentCustomerReceipt, openReceiptPrintWindow, printCustomerReceipt, type CustomerReceipt } from "./customer-receipt-print";

type Branch = { id: string; name: string };
type Purchase = {
  receiptNumber:string; saleStatus:string; totalAmount:number; currency:string; branchName:string;
  completedAt:string|null; customerLinked:boolean; receiptStatus:string; paymentState:string; paymentMethod:string|null;
  customerReceipt?:CustomerReceipt|null;
  guestNoticeAvailable?:boolean; guestNoticeStatus?:string;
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

function GuestNoticeForm({companyId,branchId,reference}:{companyId:string;branchId:string;reference:string}) {
  const [phone,setPhone]=useState("");
  const [consent,setConsent]=useState(false);
  const [confirmed,setConfirmed]=useState(false);
  const [status,setStatus]=useState("");
  const [submitted,setSubmitted]=useState(false);
  const once=useRef(false);
  const digits=phone.trim().replace(/[ -]/g,"");
  const canonical=/^07[0-9]{8}$/.test(digits)?"+256"+digits.slice(1):/^2567[0-9]{8}$/.test(digits)?"+"+digits:digits;
  const valid=/^\+2567[0-9]{8}$/.test(canonical);
  async function send() {
    if(!valid||!consent||!confirmed||once.current)return;
    once.current=true;setSubmitted(true);setPhone("");setConsent(false);setConfirmed(false);
    setStatus("Requesting the confirmation message…");
    try {
      const query=new URLSearchParams({companyId,branchId});
      const response=await fetch("/api/otyapoint/retail-checkout?"+query,{method:"POST",cache:"no-store",
        credentials:"same-origin",headers:{"content-type":"application/json"},
        body:JSON.stringify({action:"guest-notice",receiptReference:reference,phone:canonical,customerConfirmed:true,phoneConfirmed:true}),
        signal:AbortSignal.timeout(17000)});
      const body=await response.json();
      setStatus(response.ok&&body?.data?.status==="ACCEPTED"
        ?"SMS accepted by the provider. Delivery is not yet confirmed. Keep the printed receipt."
        :"Message not confirmed or already requested. Keep the printed receipt; do not resend automatically.");
    }catch{setStatus("Message outcome unconfirmed. Keep the printed receipt; do not resend automatically.");}
  }
  return <details className="atlas-workspace-form">
    <summary>Send guest receipt confirmation</summary>
    <p>Give the customer their printed receipt first. Only send the SMS if the customer requests it. It contains a private link and requires the printed receipt reference.</p>
    {!submitted&&<form onSubmit={event=>{event.preventDefault();void send();}}>
      <label htmlFor="guest-receipt-phone">Customer mobile number</label>
      <input id="guest-receipt-phone" className="input" type="tel" autoComplete="off" maxLength={32} value={phone} onChange={e=>setPhone(e.target.value)} placeholder="07… or +2567…" />
      <label><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/> Customer has the printed receipt and requests the message.</label>
      <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I confirmed this number with the customer.</label>
      <button className="button" type="submit" disabled={!valid||!consent||!confirmed}>Send SMS confirmation</button>
    </form>}
    {status&&<p role="status">{status}</p>}
  </details>;
}

export default function PurchaseLookup({ companyId, branches, defaultBranch, canCheckout=false }: { companyId:string; branches:Branch[]; defaultBranch?:string|null; canCheckout?:boolean }) {
  const [mode,setMode] = useState<"sale"|"history">(canCheckout?"sale":"history");
  const view = canCheckout ? mode : "history";
  const [checkoutState,setCheckoutState] = useState({busy:false,pending:false});
  const [selected,setSelected] = useState("");
  const branch = branches.some(b=>b.id===selected) ? selected : branches.find(b=>b.id===defaultBranch)?.id || (branches.length===1 ? branches[0].id : "");
  const [reference,setReference] = useState("");
  const [printMessage,setPrintMessage] = useState("");
  const [printingQuery,setPrintingQuery] = useState<Query|null>(null);
  const printAttempt=useRef<{controller:AbortController;popup:Window}|null>(null);
  function cancelPrint() {
    const attempt=printAttempt.current;
    if(attempt){attempt.controller.abort();attempt.popup.close();printAttempt.current=null;}
    setPrintingQuery(null);
  }
  const [query,setQuery] = useState<Query|null>(null);
  const [result,setResult] = useState<{query:Query;purchase?:Purchase;recent?:Recent[];error?:string}|null>(null);
  const defaultQuery = useMemo<Query>(()=>({branch,receipt:"",revision:0}),[branch]);
  const active = view === "history" && branch ? (query?.branch===branch ? query : defaultQuery) : null;
  const visible = result?.query===active ? result : null;
  const printing=printingQuery!==null && printingQuery===active;
  useEffect(()=>()=>{
    const attempt=printAttempt.current;
    if(attempt){attempt.controller.abort();attempt.popup.close();printAttempt.current=null;}
  },[active,companyId]);
  async function printCurrentReceipt() {
    if(!active?.receipt || printAttempt.current || !visible?.purchase?.customerReceipt) return;
    setPrintMessage("");
    let popup:Window|null;
    try{popup=openReceiptPrintWindow();}catch{setPrintMessage("Receipt printing is unavailable.");return;}
    if(!popup){setPrintMessage("Allow the receipt print window and try again.");return;}
    const controller=new AbortController();
    const attempt={controller,popup};
    printAttempt.current=attempt;setPrintingQuery(active);
    const timer=window.setTimeout(()=>controller.abort(),12000);
    try {
      const document=await fetchCurrentCustomerReceipt(companyId,active.branch,active.receipt,controller.signal);
      if(printAttempt.current!==attempt) return;
      if(!document || controller.signal.aborted) {
        popup.close();
        setResult(old=>old?.query===active&&old.purchase?{...old,purchase:{...old.purchase,customerReceipt:null}}:old);
        setPrintMessage("Current receipt could not be verified. Find the transaction again before printing.");
        return;
      }
      if(!printCustomerReceipt(popup,document)) setPrintMessage("Receipt print window closed. Try again.");
    } catch {
      if(printAttempt.current===attempt) {
        popup.close();
        setPrintMessage("Could not verify the current receipt. Try again.");
      }
    } finally {
      window.clearTimeout(timer);
      if(printAttempt.current===attempt){printAttempt.current=null;setPrintingQuery(null);}
    }
  }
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
    cancelPrint();setResult(null);
    setPrintMessage("");
    setQuery(old=>({branch,receipt:receipt.trim(),revision:(old?.revision||0)+1}));
  }
  function changeMode(next:"sale"|"history") {
    if(next===view || checkoutState.busy || (next==="history" && checkoutState.pending)) return;
    cancelPrint();setMode(next);setReference("");setQuery(null);setResult(null);setPrintMessage("");
  }
  const p=visible?.purchase;
  return <section className="panel">
    <div className="panel-head"><div><h2>{view==="sale"?"New sale":"Transactions"}</h2><p>{view==="sale"?"Choose a branch and record a reviewed cash sale.":"Review sales and open a transaction to verify or print its receipt."}</p></div></div>
    {canCheckout && <div className="atlas-sales-switch" role="group" aria-label="Sales workspace">
      <button type="button" aria-pressed={view==="sale"} disabled={checkoutState.busy} onClick={()=>changeMode("sale")}>New sale</button>
      <button type="button" aria-pressed={view==="history"} disabled={checkoutState.busy||checkoutState.pending} onClick={()=>changeMode("history")}>Transactions</button>
    </div>}
    <div className="toolbar atlas-workspace-form">
      <div className="field"><label htmlFor="purchase-branch">Branch</label>
      <select className="input" id="purchase-branch" value={branch} disabled={checkoutState.busy||checkoutState.pending} onChange={event=>{cancelPrint();setSelected(event.target.value);setQuery(null);setResult(null);setReference("");setPrintMessage("");}}>
        <option value="">Select branch</option>{branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
      </select></div>
    </div>
    {canCheckout&&branch&&<div hidden={view!=="sale"} className="atlas-checkout-pane"><RetailCheckout key={companyId+":"+branch} companyId={companyId} branchId={branch} onStateChange={setCheckoutState} onIssued={(receipt,issuedBranch)=>{
      if(issuedBranch!==branch) {setSelected(issuedBranch);setQuery(null);setResult(null);}
      setMode("history");setReference(receipt);setPrintMessage("");setQuery(old=>({branch:issuedBranch,receipt,revision:(old?.revision||0)+1}));
    }}/></div>}
    {view==="history" && <>
    {checkoutState.pending && <p role="alert">An unresolved checkout is waiting. Return to New sale to recover it before recording another.</p>}
    <form className="toolbar atlas-workspace-form" onSubmit={event=>{event.preventDefault();if(reference.trim())lookup(reference);}}>
      <div className="field atlas-search-field"><label htmlFor="purchase-reference">Transaction reference</label>
      <input className="input" id="purchase-reference" value={reference} onChange={event=>{setReference(event.target.value);if(active?.receipt){cancelPrint();setQuery(null);setResult(null);setPrintMessage("");}}} maxLength={80} placeholder="OTY-…" /></div>
      <button className="button" type="submit" disabled={!branch||!reference.trim()}>Find transaction</button>
      <button className="button" type="button" disabled={!branch} onClick={()=>{setReference("");lookup("");}}>Recent transactions</button>
    </form>
    {active&&!visible&&<p role="status">Checking current records…</p>}
    {visible?.error&&<p role="alert">{visible.error}</p>}
    {visible?.recent&&<div><p>{visible.recent.length ? "Select a transaction to review its sale and payment details." : "No recent sales in this branch."}</p>
      <div className="table-wrap" tabIndex={0} role="region" aria-label="Recent transactions"><table><thead><tr><th>Transaction</th><th>Recorded at</th><th>Sale status</th><th>Total</th></tr></thead><tbody>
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
        <button className="button" type="button" disabled={printing} onClick={()=>void printCurrentReceipt()}>{printing?"Checking receipt…":"Print customer receipt"}</button>
      </div>}
      {p.customerReceipt&&p.guestNoticeAvailable===true&&!p.guestNoticeStatus&&active&&<GuestNoticeForm
        key={companyId+":"+active.branch+":"+p.receiptNumber} companyId={companyId} branchId={active.branch} reference={p.receiptNumber}/>}
      {p.guestNoticeStatus&&<p role="status">{p.guestNoticeStatus==="ACCEPTED"?"SMS accepted by provider; delivery not confirmed.":"Guest SMS already reserved or unconfirmed. Keep the printed receipt."}</p>}
      {printMessage&&<p role="alert">{printMessage}</p>}
      {!p.customerReceipt&&<p>Customer print is unavailable until the issued cash receipt and supporting records agree.</p>}
      <p>Goods collection and bank settlement are not established by this lookup. Never use a customer PIN, SMS or screenshot to mark an electronic payment received.</p>
    </article>}
    </>}
  </section>;
}



