"use client";

import { useEffect, useRef, useState } from "react";
import { normalizedProducts, type Product } from "./catalog-data";

type Result = { state: "loading" } | { state: "failed" } | { state: "denied" } | { state: "loaded"; companyId: string; query: string; products: Product[] };

function retailPrice(product: Product) {
  return product.selling_amount === undefined ? "—" : "UGX " + product.selling_amount.toLocaleString("en-UG");
}

export default function ProductCatalog({ companyId, canCreate = false }: { companyId: string; canCreate?: boolean }) {
  const [result, setResult] = useState<Result>({ state: "loading" });
  const [revision, setRevision] = useState(0);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [writeMessage, setWriteMessage] = useState<{error:boolean;text:string} | null>(null);
  const writeInFlight = useRef(false);
  const [draft, setDraft] = useState({sku:"",name:"",cost:"",price:"",unit:"piece"});
  const setField = (key:keyof typeof draft,value:string) => setDraft(old=>({...old,[key]:value}));
  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      controller.abort();
      setResult({ state: "failed" });
    }, 12000);
    setResult({ state: "loading" });
    const params = new URLSearchParams({ view: "products", companyId });
    if (query) params.set("q", query);
    void (async () => {
      try {
        const response = await fetch("/api/otyapoint/browser-views?" + params, { credentials: "same-origin", cache: "no-store", signal: controller.signal });
        if (response.status === 403) { if (!controller.signal.aborted) setResult({ state: "denied" }); return; }
        if (!response.ok) throw new Error("catalog_unavailable");
        const body = await response.json();
        const products = normalizedProducts(body?.data);
        if (!controller.signal.aborted) setResult({ state: "loaded", companyId, query, products });
      } catch {
        if (!controller.signal.aborted) setResult({ state: "failed" });
      } finally { window.clearTimeout(timeout); }
    })();
    return () => { window.clearTimeout(timeout); controller.abort(); };
  }, [companyId, query, revision]);

  const scopedResult = result.state === "loaded" && (result.companyId !== companyId || result.query !== query) ? { state: "loading" as const } : result;
  const visible = scopedResult.state === "loaded" ? scopedResult.products.slice(0, 100) : [];
  function applySearch(value: string) {
    setResult({state:"loading"});
    setQuery(value.trim());
    setRevision(old => old + 1);
  }

  async function createProduct() {
    if (writeInFlight.current || !canCreate || scopedResult.state !== "loaded") return;
    const sku = draft.sku.trim().toUpperCase();
    const name = draft.name.trim();
    const unitOfMeasure = draft.unit.trim();
    const costAmount = Number(draft.cost);
    const sellingAmount = Number(draft.price);
    if (!/^[A-Z0-9][A-Z0-9._-]{1,39}$/.test(sku) || !name || !unitOfMeasure ||
        !draft.cost.trim() || !draft.price.trim() ||
        !Number.isSafeInteger(costAmount) || costAmount < 0 ||
        !Number.isSafeInteger(sellingAmount) || sellingAmount < 0) {
      setWriteMessage({error:true,text:"Enter a valid unique SKU, name, unit and whole UGX amounts."});
      return;
    }
    writeInFlight.current = true;
    setSaving(true);
    setWriteMessage(null);
    try {
      const params = new URLSearchParams({view:"products",companyId});
      const response = await fetch("/api/otyapoint/browser-views?"+params,{
        method:"POST",credentials:"same-origin",cache:"no-store",headers:{"content-type":"application/json"},
        body:JSON.stringify({sku,name,unitOfMeasure,costAmount,sellingAmount}),signal:AbortSignal.timeout(12000)
      });
      if (response.status === 201) {
        setDraft({sku:"",name:"",cost:"",price:"",unit:"piece"});
        setCreating(false);
        setWriteMessage({error:false,text:"Product registered. Add opening stock separately before selling stock-tracked items."});
        setSearch(sku);
        applySearch(sku);
      } else {
        const errors:Record<number,string> = {400:"Check the product details and whole UGX amounts.",401:"Your session expired. Sign in again.",403:"Your role or retail assignment does not allow product creation.",409:"This SKU already exists. Search for it before creating another product.",423:"Complete company activation before registering products.",429:"Too many requests. Try again later."};
        setWriteMessage({error:true,text:errors[response.status] || "Creation could not be confirmed. Search for this SKU before trying again."});
      }
    } catch {
      setWriteMessage({error:true,text:"Creation could not be confirmed. Search for this SKU before trying again."});
    } finally {
      writeInFlight.current = false;
      setSaving(false);
    }
  }

  return <section className="panel">
    <div className="panel-head">
      <div><h2>Product catalog</h2><p>Find products and retail prices in your company.</p></div>
      <div className="toolbar">{canCreate && scopedResult.state === "loaded" && <button className="button" type="button" onClick={()=>setCreating(true)} disabled={saving || creating}>Add product</button>}
      <button className="button" disabled={scopedResult.state === "loading" || saving} onClick={() => applySearch(query)}>Refresh</button></div>
    </div>
    {writeMessage && <p role={writeMessage.error?"alert":"status"}>{writeMessage.text}</p>}
    {creating && canCreate && <form className="atlas-product-create" onSubmit={event=>{event.preventDefault();void createProduct();}}>
      <h3>Register product</h3>
      <p>Prices are recorded in whole Uganda shillings. Product registration does not change stock or cash.</p>
      <fieldset disabled={saving}>
        <div className="toolbar atlas-workspace-form">
          <div className="field"><label htmlFor="new-product-name">Product name</label><input className="input" id="new-product-name" required maxLength={160} value={draft.name} onChange={e=>setField("name",e.target.value)}/></div>
          <div className="field"><label htmlFor="new-product-sku">Unique SKU</label><input className="input" id="new-product-sku" required minLength={2} maxLength={40} value={draft.sku} onChange={e=>setField("sku",e.target.value)} placeholder="PHONE-001"/></div>
          <div className="field"><label htmlFor="new-product-unit">Unit</label><input className="input" id="new-product-unit" required maxLength={24} value={draft.unit} onChange={e=>setField("unit",e.target.value)}/></div>
          <div className="field"><label htmlFor="new-product-cost">Cost (UGX)</label><input className="input" id="new-product-cost" type="number" inputMode="numeric" required min={0} step={1} value={draft.cost} onChange={e=>setField("cost",e.target.value)}/></div>
          <div className="field"><label htmlFor="new-product-price">Selling price (UGX)</label><input className="input" id="new-product-price" type="number" inputMode="numeric" required min={0} step={1} value={draft.price} onChange={e=>setField("price",e.target.value)}/></div>
        </div>
        <div className="toolbar atlas-workspace-form"><button className="button" type="submit" disabled={scopedResult.state!=="loaded"}>{saving?"Registering…":"Register product"}</button><button className="button" type="button" onClick={()=>{setCreating(false);setWriteMessage(null);}}>Cancel</button></div>
      </fieldset>
    </form>}
    <form className="toolbar atlas-workspace-form" onSubmit={event=>{event.preventDefault();applySearch(search);}}>
      <div className="field atlas-search-field"><label htmlFor="catalog-search">Search by product, SKU or barcode</label>
      <input className="input" id="catalog-search" type="search" value={search} maxLength={80} onChange={event=>setSearch(event.target.value)} placeholder="Enter or scan a barcode" /></div>
      <button className="button" type="submit">Search</button>
      {query && <button className="button" type="button" onClick={()=>{setSearch("");applySearch("");}}>Clear</button>}
    </form>
    {scopedResult.state === "loading" ? <p role="status">Loading products…</p> : scopedResult.state === "denied" ? <p role="status">Your company role or work assignment does not provide catalog access.</p> : scopedResult.state === "failed" ? <p role="alert">Product catalog is unavailable. Try refreshing.</p> : visible.length === 0 ? <p>{query ? "No products match this search." : "No products in your current company scope."}</p> :
      <>
      <p role="status">{visible.length} matching products shown.{scopedResult.products.length >= 100 ? " More products may exist outside this view. Refine your search." : ""}</p>
      <div className="table-wrap" tabIndex={0} role="region" aria-label="Product catalog"><table><thead><tr><th scope="col">Product</th><th scope="col">SKU</th><th scope="col">Barcode</th><th scope="col">Retail price</th><th scope="col">Unit</th><th scope="col">Status</th></tr></thead><tbody>
      {visible.map(product => <tr key={product.id}><td>{product.name || "—"}</td><td>{product.sku || "—"}</td><td>{product.barcode || "—"}</td><td>{retailPrice(product)}</td><td>{product.unit_of_measure || "—"}</td><td>{product.status || "—"}</td></tr>)}
      </tbody></table></div></>}
  </section>;
}

