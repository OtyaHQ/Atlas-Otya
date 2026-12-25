"use client";
import {useState,useEffect,useRef,useCallback} from "react";
type Row={productId:string;sku:string;name:string;locationId:string;branchId:string;branchName:string;locationName:string;quantity:number;serialRequired:boolean;serialRegistrationAllowed:boolean};
export default function StockControls({companyId}:{companyId:string}){
 const [rows,setRows]=useState<Row[]>([]),[selected,setSelected]=useState(""),[destination,setDestination]=useState(""),[quantity,setQuantity]=useState(""),[reason,setReason]=useState(""),[serial,setSerial]=useState(""),[confirm,setConfirm]=useState(false),[mode,setMode]=useState<"transfer"|"serial-registration">("transfer"),[busy,setBusy]=useState(false),[message,setMessage]=useState(""),[retry,setRetry]=useState(false);
 const pending=useRef<{key:string;body:string;view:string;branchId:string}|null>(null),locked=useRef(false);
 const refresh=useCallback(async()=>{try{const r=await fetch("/api/otyapoint/browser-views?"+new URLSearchParams({view:"stock-options",companyId}),{cache:"no-store",signal:AbortSignal.timeout(8000)});const v=await r.json();if(!r.ok||!Array.isArray(v.data))throw Error();setRows(v.data);}catch{setMessage("Stock records unavailable. Refresh and try again.");}},[companyId]);
 useEffect(()=>{void refresh()},[refresh]);
 const source=rows.find(x=>x.productId+":"+x.locationId===selected);
 const destinations=rows.filter(x=>source&&x.productId===source.productId&&x.locationId!==source.locationId);
 const valid=!!source&&confirm&&(mode==="transfer"? !source.serialRequired&&destinations.some(x=>x.locationId===destination)&&Number.isSafeInteger(Number(quantity))&&Number(quantity)>0&&Number(quantity)<=source.quantity&&reason.trim().length>=4:/^[A-Za-z0-9][A-Za-z0-9._:-]{2,63}$/.test(serial.trim())&&source.quantity>0&&source.serialRegistrationAllowed);
 async function submit(){
  if(locked.current||(!pending.current&&(!valid||!source)))return;
  locked.current=true;setBusy(true);setMessage("");
  if(!pending.current&&source)pending.current={key:crypto.randomUUID(),view:mode,branchId:source.branchId,body:JSON.stringify(mode==="transfer"?{sourceLocationId:source.locationId,destinationLocationId:destination,productId:source.productId,quantity:Number(quantity),reason,confirmPhysicalTransfer:true}:{productId:source.productId,serial:serial.trim(),confirmSerialTracking:true})};
  try{
   const p=pending.current!;
   const r=await fetch("/api/otyapoint/browser-views?"+new URLSearchParams({view:p.view,companyId,branchId:p.branchId}),{method:"POST",headers:{"content-type":"application/json","idempotency-key":p.key},body:p.body,signal:AbortSignal.timeout(12000)});
   if(r.ok){const v=await r.json();if(p.view==="transfer"?v?.data?.status!=="CONFIRMED_PHYSICAL_TRANSFER":v?.data?.registered!==true)throw Error();pending.current=null;setRetry(false);setConfirm(false);setMessage("Record confirmed.");setQuantity("");setSerial("");void refresh();}
   else if(r.status>=500){setRetry(true);setMessage("Confirmation unavailable. Retry the exact same request or review records first.");}
   else{pending.current=null;setRetry(false);setConfirm(false);setMessage("Not confirmed. Refresh stock and review your selection.");}
  }catch{setRetry(true);setMessage("Confirmation unavailable. Retry the exact same request.");}
  finally{locked.current=false;setBusy(false);}
 }
 return <section className="panel"><div className="panel-head"><div><h2>Stock controls</h2><p>Register identifiers and record confirmed movements between stock locations.</p></div><button type="button" className="button" disabled={busy||retry} onClick={()=>void refresh()}>Refresh stock</button></div>
 <form className="atlas-pickup-form" onSubmit={e=>{e.preventDefault();void submit()}}>
 <label>Action<select value={mode} disabled={busy||retry} onChange={e=>{setMode(e.target.value as typeof mode);setSelected("");setDestination("");setConfirm(false);}}><option value="transfer">Confirmed stock transfer</option><option value="serial-registration">Register serial identifier</option></select></label>
 <label>Source stock<select disabled={busy||retry} value={selected} onChange={e=>{setSelected(e.target.value);setDestination("");setConfirm(false);}}><option value="">Select product and location</option>{rows.filter(x=>x.quantity>0&&(mode==="transfer"||x.serialRegistrationAllowed)).map(x=><option key={x.productId+":"+x.locationId} value={x.productId+":"+x.locationId}>{x.name} · {x.sku} · {x.branchName}/{x.locationName} · {x.quantity}</option>)}</select></label>
 {mode==="transfer"?<>
 <label>Destination<select value={destination} disabled={busy||retry} onChange={e=>setDestination(e.target.value)}><option value="">Select destination</option>{destinations.map(x=><option key={x.locationId} value={x.locationId}>{x.branchName} / {x.locationName}</option>)}</select></label>
 <label>Quantity<input type="number" min="1" max={source?.quantity||1} value={quantity} disabled={busy||retry} onChange={e=>setQuantity(e.target.value)}/></label>
 <label>Reason<input value={reason} maxLength={240} disabled={busy||retry} onChange={e=>setReason(e.target.value)}/></label>
 {source?.serialRequired&&<p>Serialized stock must use a dedicated unit-transfer workflow; do not move it via quantity alone.</p>}
 </>:<><label>Serial<input value={serial} maxLength={64} disabled={busy||retry} onChange={e=>setSerial(e.target.value)}/></label><p>First registration enables serial-required sales for this product. Register all relevant units before taking serialized orders. This does not add stock.</p></>}
 <label><input type="checkbox" checked={confirm} disabled={busy||retry} onChange={e=>setConfirm(e.target.checked)}/> {mode==="transfer"?"I confirm stock has physically reached the destination.":"I confirm this identifier belongs to a physical unit at this stock location."}</label>
 {message&&<p role="status">{message}</p>}<button type="submit" className="button atlas-primary" disabled={busy||(!retry&&!valid)}>{busy?"Recording…":retry?"Retry same record":"Confirm record"}</button></form></section>
}
