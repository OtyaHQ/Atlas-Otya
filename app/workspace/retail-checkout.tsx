"use client";

import {useEffect,useRef,useState} from "react";
import {normalizedProducts,type Product} from "./catalog-data";

type Item={productId:string;quantity:number};
type Quote={currency:"UGX";status:"QUOTE_ONLY";totalAmount:number;lines:{productId:string;name:string;sku:string;quantity:number;unitPriceAmount:number;lineTotalAmount:number}[]};
type Marker={key:string;branchId:string};
type SaleBody={action:"sale";items:Item[];cashSessionId:string;expectedTotalAmount:number;cashReceived:true;customerPhone?:string;customerReceiptRequested?:true};
type Outcome={receiptNumber:string;status:string;totalAmount:number;currency:"UGX"};
const money=(v:number)=>"UGX "+v.toLocaleString("en-UG");
const keyPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const idPattern=/^[A-Za-z0-9._:-]{1,80}$/;
function readMarker(name:string):Marker|null{
  const raw=localStorage.getItem(name);
  if(!raw)return null;
  const marker=JSON.parse(raw);
  if(!marker||!keyPattern.test(marker.key)||!idPattern.test(marker.branchId))throw new Error("invalid_pending_checkout");
  return {key:marker.key,branchId:marker.branchId};
}
function parseOutcome(value:unknown):Outcome{
  const row=value as Outcome;
  if(!row||!idPattern.test(row.receiptNumber)||row.currency!=="UGX"||!Number.isSafeInteger(row.totalAmount)||row.totalAmount<=0||typeof row.status!=="string")throw new Error("invalid_outcome");
  return row;
}

export default function RetailCheckout({companyId,branchId,onIssued,onStateChange}:{companyId:string;branchId:string;onIssued:(receipt:string,branch:string)=>void;onStateChange?:(state:{busy:boolean;pending:boolean})=>void}){
  const storageKey="atlas.pending.cash.v1."+companyId;
  const [ready,setReady]=useState(false);
  const [pending,setPending]=useState<Marker|null>(null);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const [products,setProducts]=useState<Product[]>([]);
  const [search,setSearch]=useState("");
  const [items,setItems]=useState<Item[]>([]);
  const [productId,setProductId]=useState("");
  const [qty,setQty]=useState("1");
  const [sessions,setSessions]=useState<{id:string;name:string}[]>([]);
  const [cashSessionId,setCashSessionId]=useState("");
  const [canLink,setCanLink]=useState(false);
  const [link,setLink]=useState(false);
  const [phone,setPhone]=useState("");
  const [quote,setQuote]=useState<Quote|null>(null);
  const [received,setReceived]=useState(false);
  const [outcome,setOutcome]=useState<Outcome|null>(null);
  const retry=useRef<{marker:Marker;body:SaleBody}|null>(null);
  const inFlight=useRef(false);
  useEffect(()=>{
    const read=()=>{try{setPending(readMarker(storageKey));setReady(true);}catch{setReady(false);setMessage("Could not read pending checkout state. Do not post a sale from this browser.");}};
    read();
    const storage=(e:StorageEvent)=>{if(e.key===storageKey||e.key===null)read();};
    window.addEventListener("storage",storage);
    return()=>window.removeEventListener("storage",storage);
  },[storageKey]);
  useEffect(()=>{onStateChange?.({busy,pending:!!pending});},[busy,pending,onStateChange]);
  useEffect(()=>{
    if(!pending&&!busy)return;
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue="";};
    window.addEventListener("beforeunload",warn);return()=>window.removeEventListener("beforeunload",warn);
  },[pending,busy]);
  async function checkout(branch:string,body:Record<string,unknown>,key?:string){
    const params=new URLSearchParams({companyId,branchId:branch});
    const r=await fetch("/api/otyapoint/retail-checkout?"+params,{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"content-type":"application/json",...(key?{"idempotency-key":key}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
    const b=await r.json();return {r,b};
  }
  function invalidate(){setQuote(null);setReceived(false);setOutcome(null);}
  async function refresh(){
    if(!branchId||inFlight.current||pending)return;
    inFlight.current=true;setBusy(true);setMessage("");invalidate();
    try{
      const params=new URLSearchParams({view:"products",companyId,q:search.trim()});
      const [catalog,s]=await Promise.all([fetch("/api/otyapoint/browser-views?"+params,{credentials:"same-origin",cache:"no-store",signal:AbortSignal.timeout(12000)}),checkout(branchId,{action:"sessions"})]);
      if(!catalog.ok||!s.r.ok||!Array.isArray(s.b?.data))throw new Error("unavailable");
      const loaded=normalizedProducts((await catalog.json()).data).filter(p=>p.status==="ACTIVE"&&p.selling_amount!==undefined);
      setProducts(loaded);setSessions(s.b.data);setCanLink(s.b.automaticCustomerReceipts===true);
      if(!s.b.automaticCustomerReceipts){setLink(false);setPhone("");}
      setCashSessionId(old=>s.b.data.some((x:{id:string})=>x.id===old)?old:s.b.data.length===1?s.b.data[0].id:"");
    }catch{setProducts([]);setSessions([]);setCashSessionId("");setCanLink(false);setMessage("Checkout unavailable. Verify the active company, branch, cash session and deployed API.");}
    finally{inFlight.current=false;setBusy(false);}
  }
  async function requestQuote(){
    if(inFlight.current||pending||!items.length||!cashSessionId||!branchId)return;
    inFlight.current=true;setBusy(true);setMessage("");invalidate();
    try{const {r,b}=await checkout(branchId,{action:"quote",items});if(!r.ok||b?.data?.status!=="QUOTE_ONLY"||!Number.isSafeInteger(b.data.totalAmount)||!Array.isArray(b.data.lines))throw new Error("quote_failed");setQuote(b.data);}
    catch{setMessage("Could not confirm current price and availability. Review stock and try again.");}
    finally{inFlight.current=false;setBusy(false);}
  }
  async function settle(mode:"new"|"retry"|"status"){
    if(inFlight.current||!ready||!navigator.locks){setMessage("Secure browser checkout locking is unavailable. No sale was submitted.");return;}
    if(mode==="new"&&(!quote||!received||!cashSessionId||!branchId||!items.length||(link&&!/^\+256\d{9}$/.test(phone))))return;
    inFlight.current=true;setBusy(true);setMessage("");
    try{await navigator.locks.request(storageKey,{ifAvailable:true},async lock=>{
      if(!lock){setMessage("Another checkout is in progress in this browser.");return;}
      let marker=readMarker(storageKey);
      if(mode==="new"){
        if(marker){setPending(marker);setMessage("Recover the existing checkout before starting another.");return;}
        marker={key:crypto.randomUUID(),branchId};
        const body:SaleBody={action:"sale",items:items.map(x=>({...x})),cashSessionId,expectedTotalAmount:quote!.totalAmount,cashReceived:true,...(link?{customerPhone:phone,customerReceiptRequested:true}:{})};
        // Persist only a random reference and branch, never phone, cart, or payment data.
        localStorage.setItem(storageKey,JSON.stringify(marker));setPending(marker);retry.current={marker,body};
      }
      if(!marker){setPending(null);setMessage("No unresolved checkout was found.");return;}
      const attempt=retry.current;
      if(mode!=="status"&&(!attempt||attempt.marker.key!==marker.key||attempt.marker.branchId!==marker.branchId)){setMessage("Original sale details are not available. Check the recorded result; do not create another sale.");return;}
      const {r,b}=await checkout(marker.branchId,mode==="status"?{action:"status"}:attempt!.body,marker.key);
      if(!r.ok){
        // Only the first attempt's exact pre-write amount mismatch is a known rejection.
        if(mode==="new"&&r.status===409&&b?.error==="retail_total_changed"){
          localStorage.removeItem(storageKey);setPending(null);retry.current=null;invalidate();setMessage("The price changed before posting. No sale was recorded; review the new quote.");return;
        }
        setMessage(mode==="status"&&r.status===404?"No sale observed yet. This does not prove the original request failed. Retry the same request if available, or ask the owner to reconcile it.":"Sale not confirmed. Do not record a second sale; check status or retry the exact same request.");return;
      }
      const result=parseOutcome(b.data);
      localStorage.removeItem(storageKey);setPending(null);retry.current=null;setOutcome(result);setQuote(null);setReceived(false);setItems([]);setPhone("");setLink(false);
      onIssued(result.receiptNumber,marker.branchId);
      setMessage("Record located. Open the recorded transaction and verify the current status before printing.");
    });}catch{setMessage("The result could not be confirmed. Do not collect or record the payment again. Check the existing checkout.");}
    finally{inFlight.current=false;setBusy(false);}
  }
  const chosen=products.find(p=>p.id===productId);
  const blocked=!ready||!!pending||busy||!branchId;
  return <div>
    <h3>Cash checkout</h3><p>Review current Atlas prices and confirm cash already received. No electronic payment is initiated.</p>
    {message&&<p role="status">{message}</p>}
    {pending&&<div role="alert"><strong>Unresolved checkout — do not create a second sale.</strong><p>Reference: {pending.key}</p><button className="button" type="button" disabled={busy||!ready} onClick={()=>void settle("status")}>Check recorded sale</button> <button className="button" type="button" disabled={busy||!ready||retry.current?.marker.key!==pending.key} onClick={()=>void settle("retry")}>Retry exact request</button></div>}
    {outcome&&<p role="status">{outcome.receiptNumber} · {outcome.status} · {money(outcome.totalAmount)}</p>}
    <fieldset disabled={blocked}>
      <div className="toolbar atlas-workspace-form">
        <div className="field"><label htmlFor="checkout-search">Product lookup</label><input id="checkout-search" className="input" maxLength={80} value={search} onChange={e=>setSearch(e.target.value)}/></div>
        <button className="button" type="button" onClick={()=>void refresh()}>Load products and cash drawers</button>
        <div className="field"><label htmlFor="checkout-drawer">Open retail cash drawer</label><select id="checkout-drawer" className="input" value={cashSessionId} onChange={e=>{setCashSessionId(e.target.value);invalidate();}}><option value="">Select drawer</option>{sessions.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
      </div>
      <div className="toolbar atlas-workspace-form">
        <div className="field"><label htmlFor="checkout-product">Product</label><select id="checkout-product" className="input" value={productId} onChange={e=>setProductId(e.target.value)}><option value="">Select product</option>{products.map(p=><option key={p.id} value={p.id}>{p.name} · {p.sku}</option>)}</select></div>
        <div className="field"><label htmlFor="checkout-qty">Quantity</label><input id="checkout-qty" className="input" type="number" min={1} max={10000} value={qty} onChange={e=>setQty(e.target.value)}/></div>
        <button className="button" type="button" disabled={!chosen||items.length>=40||items.some(x=>x.productId===productId)||!Number.isInteger(Number(qty))||Number(qty)<1||Number(qty)>10000} onClick={()=>{setItems(old=>[...old,{productId,quantity:Number(qty)}]);setProductId("");setQty("1");invalidate();}}>Add item</button>
      </div>
      {items.length>0&&<ul>{items.map(item=><li key={item.productId}>{products.find(p=>p.id===item.productId)?.name||item.productId} × {item.quantity} <button type="button" className="button" onClick={()=>{setItems(old=>old.filter(x=>x.productId!==item.productId));invalidate();}}>Remove</button></li>)}</ul>}
      <button className="button" type="button" disabled={!items.length||!cashSessionId} onClick={()=>void requestQuote()}>Review server quote</button>
      {quote&&<div><h4>Confirmed quote — {money(quote.totalAmount)}</h4><ul>{quote.lines.map(line=><li key={line.productId}>{line.name} × {line.quantity}: {money(line.lineTotalAmount)}</li>)}</ul>
        {canLink&&<><label><input type="checkbox" checked={link} onChange={e=>{setLink(e.target.checked);if(!e.target.checked)setPhone("");setReceived(false);}}/> Customer requested an account receipt</label>{link&&<div className="field"><label htmlFor="checkout-phone">Customer phone in +256 format</label><input id="checkout-phone" className="input" type="tel" maxLength={13} value={phone} onChange={e=>{setPhone(e.target.value);setReceived(false);}} autoComplete="off"/></div>}</>}
        <p>The printed receipt remains available whether or not an account is linked.</p>
        <label><input type="checkbox" checked={received} onChange={e=>setReceived(e.target.checked)}/> I have physically received {money(quote.totalAmount)} in cash.</label>
        <div><button className="button" type="button" disabled={!received||(link&&!/^\+256\d{9}$/.test(phone))} onClick={()=>void settle("new")}>Record cash sale</button></div></div>}
    </fieldset>
  </div>;
}
