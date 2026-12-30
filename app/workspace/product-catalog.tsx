"use client";

import { useEffect, useState } from "react";
import { normalizedProducts, type Product } from "./catalog-data";

type Result = { state: "loading" } | { state: "failed" } | { state: "denied" } | { state: "loaded"; companyId: string; query: string; products: Product[] };

function retailPrice(product: Product) {
  return product.selling_amount === undefined ? "—" : "UGX " + product.selling_amount.toLocaleString("en-UG");
}

export default function ProductCatalog({ companyId }: { companyId: string }) {
  const [result, setResult] = useState<Result>({ state: "loading" });
  const [revision, setRevision] = useState(0);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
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

  return <section className="panel">
    <div className="panel-head">
      <div><h2>Product catalog</h2><p>Find products and retail prices in your company.</p></div>
      <button className="button" disabled={scopedResult.state === "loading"} onClick={() => applySearch(query)}>Refresh</button>
    </div>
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

