import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// Node tests use the actual BFF module with only the two runtime-only modules
// replaced. No real authentication service, provider or account is contacted.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "./otya-runtime" && (context.parentURL?.endsWith("/browser-views.ts") || context.parentURL?.endsWith("/retail-checkout.ts"))) return next("./otya-runtime.ts", context);
    if (specifier === "server-only") return { url: "data:text/javascript,export%20{}", shortCircuit: true };
    if (specifier === "cloudflare:workers") {
      return { url: "data:text/javascript,export%20const%20env%3DglobalThis.__opointTestBindings", shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { getOtyaSession, proxyOpointRequest, readJsonBody, hasSameOrigin, ACCESS_COOKIE, REFRESH_COOKIE } =
  await import("../lib/server/otya-runtime.ts");
const { readBrowserView, writeBrowserView } = await import("../lib/server/browser-views.ts");
const calls = [];
const browserRequests = [];
let browserResponse = () => Response.json({ data: [] });
let identity = { status: 200, body: { ok: true, user_id: "synthetic", email: "test@example.invalid", email_verified: true } };
let company = { data: { userId: "synthetic", memberships: [] } };
const reply = ({ status, body }) => Response.json(body, { status });
globalThis.__opointTestBindings = {
  OTYA_ID: { async fetch(req) {
    calls.push(new URL(req.url).pathname);
    return reply(identity);
  } },
  OPOINT_API: { async fetch(req) {
    calls.push(new URL(req.url).pathname);
    if (new URL(req.url).pathname === "/v1/me") return Response.json(company);
    browserRequests.push(req);
    return browserResponse();
  } },
};
const sessionRequest = () => new Request("https://opoint.invalid/session", {
  headers: { cookie: ACCESS_COOKIE + "=synthetic; " + REFRESH_COOKIE + "=synthetic-refresh" },
});
const verifiedIdentity = () => ({ status: 200, body: { ok: true, user_id: "synthetic", email: "test@example.invalid", email_verified: true } });

test("dashboard parser cancels an oversized streaming body even without Content-Length", async () => {
  let cancelled = false;
  const body = new ReadableStream({
    pull(c) { c.enqueue(new Uint8Array(1024)); },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  const result = await readJsonBody(new Request("https://opoint.invalid/sign-in", {
    method: "POST", body, duplex: "half",
  }), 2048);
  assert.deepEqual(result, { error: "request_too_large", status: 413 });
  assert.equal(cancelled, true);
});

test("temporary OID verify failures do not refresh or clear valid cookies", async () => {
  for (const status of [408, 425, 429, 500, 503, 404]) {
    identity = { status, body: { error: "unavailable" } };
    calls.length = 0;
    const result = await getOtyaSession(sessionRequest());
    assert.equal(result.status, 503);
    assert.equal(result.cookieHeaders.get("set-cookie"), null);
    assert.deepEqual(calls, ["/auth/verify"]);
  }
});

test("malformed verification response does not erase cookies or query memberships", async () => {
  identity = { status: 200, body: { ok: true } };
  calls.length = 0;
  const result = await getOtyaSession(sessionRequest());
  assert.equal(result.error, "identity_response_invalid");
  assert.equal(result.status, 503);
  assert.equal(result.cookieHeaders.get("set-cookie"), null);
  assert.deepEqual(calls, ["/auth/verify"]);
});

test("malformed or mismatched Opoint membership response cannot unlock owner setup", async () => {
  identity = verifiedIdentity();
  for (const body of [{}, { data: { userId: "other", memberships: [] } }, { data: { userId: "synthetic" } }, { data: { userId: "synthetic", memberships: [null] } }]) {
    company = body;
    const result = await getOtyaSession(sessionRequest());
    assert.equal(result.error, "company_response_invalid");
    assert.equal(result.status, 503);
  }
});

test("empty memberships alone do not permit owner setup", async () => {
  identity = verifiedIdentity();
  company = { data: { userId: "synthetic", memberships: [] } };
  const result = await getOtyaSession(sessionRequest());
  assert.equal(result.authenticated, true);
  assert.deepEqual(result.session.memberships, []);
  assert.equal(result.session.ownerBootstrapAllowed, false);
});

test("owner bootstrap eligibility requires an explicit true from Opoint and no active memberships", async () => {
  identity = verifiedIdentity();
  for (const [ownerBootstrapAllowed, memberships, expected] of [[true, [], true], ["true", [], false], [true, [{company_id: "company-a", role_key: "OWNER", status: "ACTIVE"}], false]]) {
    company = { data: { userId: "synthetic", memberships, ownerBootstrapAllowed } };
    const result = await getOtyaSession(sessionRequest());
    assert.equal(result.authenticated, true);
    assert.equal(result.session.ownerBootstrapAllowed, expected);
  }
});

function viewRequest(query, init = {}) {
  return new Request("https://opoint.invalid/api/otyapoint/browser-views?" + query, {
    ...init,
    headers: { cookie: ACCESS_COOKIE + "=synthetic", ...init.headers },
  });
}
function scope(role = "OWNER", status = "ACTIVE") {
  identity = verifiedIdentity();
  company = { data: { userId: "synthetic", memberships: [{ company_id: "company-a", role_key: role, status }] } };
  browserRequests.length = 0;
  browserResponse = () => Response.json({ data: [] });
}

test("browser consolidation rejects cross-origin, arbitrary paths, duplicate scope, and writes before authentication", async () => {
  scope();
  calls.length = 0;
  for (const [query, init, status] of [
    ["view=products&companyId=company-a", {method:"POST"}, 405],
    ["view=products&companyId=company-a", {headers:{"sec-fetch-site":"same-site"}}, 403],
    ["view=products&companyId=company-a", {headers:{origin:"https://other.invalid"}}, 403],
    ["view=products&companyId=company-a&companyId=company-b", {}, 400],
    ["view=products&companyId=company-a&path=/admin", {}, 400],
    ["view=products&companyId=company-a&q=a&q=b", {}, 400],
    ["view=products&companyId=company-a&q=" + "x".repeat(81), {}, 400],
    ["view=finance-overview&companyId=company-a&q=not-allowed", {}, 400],
    ["view=__proto__&companyId=company-a", {}, 400],
    ["view=finance-records&companyId=company-a&kind=execute-payment", {}, 400],
  ]) {
    assert.equal((await readBrowserView(viewRequest(query, init))).status, status);
  }
  assert.deepEqual(calls, []);
});

test("only active selected-company memberships can read products and finance roles cannot be bypassed", async () => {
  scope("CASHIER");
  assert.equal((await readBrowserView(viewRequest("view=products&companyId=company-b"))).status, 403);
  assert.equal((await readBrowserView(viewRequest("view=finance-overview&companyId=company-a"))).status, 403);
  scope("OWNER", "SUSPENDED");
  assert.equal((await readBrowserView(viewRequest("view=products&companyId=company-a"))).status, 403);
  assert.equal(browserRequests.length, 0);
  scope("CASHIER");
  const product = await readBrowserView(viewRequest("view=products&companyId=company-a"));
  assert.equal(product.status, 200);
  assert.match(product.headers.get("cache-control"), /no-store/);
  assert.deepEqual(await product.json(), { data: [] });
  assert.equal(browserRequests[0].url, "https://opoint/v1/products?companyId=company-a");
  assert.equal(browserRequests[0].headers.get("X-Company-ID"), "company-a");
  assert.equal(browserRequests[0].headers.get("authorization"), "Bearer synthetic");
  browserResponse = () => Response.json({data:[{id:"p1",name:"Sample",sku:"S",status:"ACTIVE",unit_of_measure:"each",barcode:"1234567",selling_amount:15000,currency:"UGX",cost_amount:12345,description:"internal"}]});
  const masked = await readBrowserView(viewRequest("view=products&companyId=company-a&q=1234567"));
  assert.equal(new URL(browserRequests.at(-1).url).searchParams.get("q"), "1234567");
  assert.deepEqual(await masked.json(), {data:[{id:"p1",name:"Sample",sku:"S",status:"ACTIVE",unit_of_measure:"each",barcode:"1234567",selling_amount:15000,currency:"UGX"}]});
});

test("authorized finance reads are forwarded only to the existing company-scoped routes", async () => {
  for (const role of ["OWNER", "ADMIN", "ACCOUNTANT", "AUDITOR"]) {
    scope(role);
    for (const kind of ["expenses", "purchases", "reconciliations", "journals", "payments", "cash-sessions", "suppliers"]) {
      assert.equal((await readBrowserView(viewRequest("view=finance-records&companyId=company-a&kind=" + kind))).status, 200);
      const target = new URL(browserRequests.at(-1).url);
      assert.equal(target.pathname, "/v1/finance/records");
      assert.equal(target.searchParams.get("kind"), kind);
      assert.equal(target.searchParams.get("companyId"), "company-a");
    }
    browserResponse = () => Response.json({data:{currency:"UGX"},secret:"not-for-browser"}, {headers:{"set-cookie":"untrusted=1"}});
    const overview = await readBrowserView(viewRequest("view=finance-overview&companyId=company-a"));
    assert.equal(overview.status, 200);
    assert.deepEqual(await overview.json(), {data:{currency:"UGX"}});
    assert.equal(overview.headers.get("set-cookie"), null);
  }
});

test("malformed, oversized and unavailable backend responses never become empty results", async () => {
  scope();
  for (const failed of [
    () => Response.json({}),
    () => Response.json({data:[null]}),
    () => new Response("<html>Gateway error</html>", {headers:{"content-type":"text/html"}}),
    () => Response.json({data:[{name:"x".repeat(2*1024*1024)}]}),
    () => new Response("{invalid",{headers:{"content-type":"application/json"}}),
  ]) {
    browserResponse = failed;
    const result = await readBrowserView(viewRequest("view=products&companyId=company-a"));
    assert.equal(result.status, 502);
    assert.equal((await result.json()).data, undefined);
  }
  browserResponse = () => Response.json({error:"backend details"}, {status:503});
  assert.equal((await readBrowserView(viewRequest("view=products&companyId=company-a"))).status, 503);
});

test("protected mutations reject a contradictory browser fetch-site even with a matching Origin", () => {
  assert.equal(hasSameOrigin(viewRequest("", {headers:{origin:"https://opoint.invalid","sec-fetch-site":"same-origin"}})), true);
  assert.equal(hasSameOrigin(viewRequest("", {headers:{origin:"https://opoint.invalid","sec-fetch-site":"same-site"}})), false);
  assert.equal(hasSameOrigin(viewRequest("", {headers:{origin:"https://opoint.invalid"}})), true);
});

test("purchase lookup and recent receipts route only to authorized scoped reads and hide private fields", async () => {
  scope("CASHIER");
  const query="view=purchase-lookup&companyId=company-a&branchId=branch-a&receipt=OTY-123";
  for(const q of [query+"&receipt=other",query+"&branchId=branch-b","view=purchase-lookup&companyId=company-a&receipt=OTY-123",query+"&path=/admin"]) {
    assert.equal((await readBrowserView(viewRequest(q))).status,400);
  }
  assert.equal((await readBrowserView(viewRequest(query.replace("company-a","company-b")))).status,403);
  assert.equal(browserRequests.length,0);
  const record={receiptNumber:"OTY-123",saleStatus:"COMPLETED",currency:"UGX",totalAmount:3000,completedAt:"2026-12-24",branchName:"Main",customerLinked:false,receiptStatus:"NOT_ISSUED",paymentState:"CASH_RECORDED",paymentMethod:"CASH",items:[{sku:"CABLE",name:"Cable",quantity:2,unitPrice:1500,total:3000}]};
  browserResponse=()=>Response.json({data:{...record,customer_phone:"private",cost_amount:1500,items:[{...record.items[0],unit_cost:750}]}});
  const result=await readBrowserView(viewRequest(query));
  assert.equal(result.status,200);
  assert.deepEqual(await result.json(),{data:record});
  assert.match(result.headers.get("cache-control"),/no-store/);
  const target=new URL(browserRequests.at(-1).url);
  assert.equal(target.pathname,"/v1/retail/purchase-lookup");
  assert.equal(target.searchParams.get("branchId"),"branch-a");
  assert.equal(target.searchParams.get("receipt"),"OTY-123");
  browserResponse=()=>Response.json({data:{...record,paymentState:"PAID"}});
  assert.equal((await readBrowserView(viewRequest(query))).status,502);
  browserResponse=()=>Response.json({data:[{receipt_number:"OTY-123",status:"COMPLETED",total_amount:3000,created_at:"2026-12-24",customer_name:"private",cost_amount:1500}]});
  const recent=await readBrowserView(viewRequest("view=recent-purchases&companyId=company-a&branchId=branch-a"));
  assert.deepEqual(await recent.json(),{data:[{receiptNumber:"OTY-123",saleStatus:"COMPLETED",totalAmount:3000,createdAt:"2026-12-24"}]});
  assert.equal(new URL(browserRequests.at(-1).url).pathname,"/v1/sales");
  browserResponse=()=>Response.json({error:"work_area_assignment_required"},{status:403});
  assert.equal((await readBrowserView(viewRequest(query))).status,403);
});

test("browser receipt printing exposes only a matching issued cash receipt and fails closed", async () => {
  scope("CASHIER");
  const query="view=purchase-lookup&companyId=company-a&branchId=branch-a&receipt=OTY-123";
  const record={receiptNumber:"OTY-123",saleStatus:"COMPLETED",currency:"UGX",totalAmount:3000,completedAt:"2026-12-24T08:00:00Z",branchName:"Main",customerLinked:false,receiptStatus:"ISSUED",paymentState:"CASH_RECORDED",paymentMethod:"CASH",items:[{sku:"CABLE",name:"Cable",quantity:2,unitPrice:1500,total:3000}]};
  const doc={reference:"OTY-123",companyName:"Otya",branchName:"Main",issuedAt:"2026-12-24T08:00:00Z",currency:"UGX",paymentMethod:"CASH",subtotal:3000,discount:0,tax:0,total:3000,items:[{name:"Cable",quantity:2,unitPrice:1500,discount:0,total:3000}]};
  browserResponse=()=>Response.json({data:{...record,customerReceipt:{...doc,customerPhone:"private",providerReference:"private",items:[{...doc.items[0],unitCost:500}]}}});
  const result=await readBrowserView(viewRequest(query));
  assert.equal(result.status,200);
  assert.deepEqual((await result.json()).data.customerReceipt,doc);
  for (const changed of [
    {...record,receiptStatus:"VOIDED",customerReceipt:doc},
    {...record,paymentState:"ELECTRONIC_REVIEW",customerReceipt:doc},
    {...record,customerReceipt:{...doc,reference:"other"}},
    {...record,customerReceipt:{...doc,branchName:"Other"}},
    {...record,customerReceipt:{...doc,total:3001}},
    {...record,customerReceipt:{...doc,items:[{...doc.items[0],name:"Other"}]}},
    {...record,customerReceipt:{...doc,items:[{...doc.items[0],discount:1}]}},
    {...record,customerReceipt:{...doc,issuedAt:"bad"}},
  ]){
    browserResponse=()=>Response.json({data:changed});
    const r=await readBrowserView(viewRequest(query));
    assert.equal(r.status,200);
    assert.equal((await r.json()).data.customerReceipt,undefined);
  }
});

test.after(() => { hooks.deregister(); delete globalThis.__opointTestBindings; });

test("sandbox host uses only the private Atlas binding, requires an assertion, and never creates OID cookies",async()=>{
  calls.length=0;
  const previous=company;
  company={data:{userId:"synthetic-owner",email:"owner@local.invalid",memberships:[{company_id:"synthetic-company",company_slug:"otya-sandbox",role_key:"OWNER",status:"ACTIVE"}]}};
  try {
    const missing=await getOtyaSession(new Request("https://atlas-staging.otya.site/workspace",{headers:{cookie:ACCESS_COOKIE+"=production-token"}}));
    assert.equal(missing.authenticated,false);assert.deepEqual(calls,[]);
    const r=await getOtyaSession(new Request("https://atlas-staging.otya.site/workspace",{headers:{"cf-access-jwt-assertion":"synthetic-assertion"}}));
    assert.equal(r.authenticated,true);assert.equal(r.session.sandbox,true);assert.equal(r.session.cookieHeaders.get("set-cookie"),null);assert.deepEqual(calls,["/v1/me"]);
    company={data:{userId:"production-owner",email:"other@example.invalid",memberships:[]}};
    assert.equal((await getOtyaSession(new Request("https://atlas-staging.otya.site/workspace",{headers:{"cf-access-jwt-assertion":"synthetic-assertion"}}))).status,503);
  }finally{company=previous;calls.length=0;}
});


test("sandbox may forward a unique Access application cookie to private verification only", async () => {
  const previous = company;
  const binding = globalThis.__opointTestBindings.OPOINT_API;
  const original = binding.fetch;
  const forwarded = [];
  const token = "test.header.signature";
  const request = (headers, host = "atlas-staging.otya.site") => new Request("https://" + host + "/workspace", { headers });
  company = { data: { userId: "synthetic-owner", email: "owner@local.invalid", memberships: [{ company_id: "synthetic-company", company_slug: "otya-sandbox", role_key: "OWNER", status: "ACTIVE" }] } };
  binding.fetch = async req => { forwarded.push(req.headers.get("authorization")); return original(req); };
  try {
    const accepted = await getOtyaSession(request({ cookie: "CF_Authorization=" + token }));
    assert.equal(accepted.authenticated, true);
    assert.equal(accepted.session.sandbox, true);
    assert.equal(accepted.session.cookieHeaders.get("set-cookie"), null);
    assert.deepEqual(forwarded, ["Bearer " + token]);
    for (const cookie of ["CF_Authorization=bad", "CF_Authorization=" + token + "; CF_Authorization=" + token, "CF_Authorization=%", ACCESS_COOKIE + "=" + token]) {
      assert.equal((await getOtyaSession(request({ cookie }))).authenticated, false);
    }
    assert.equal(forwarded.length, 1);
    binding.fetch = async req => { forwarded.push(req.headers.get("authorization")); return Response.json({error:"unauthorized"}, {status:401}); };
    assert.equal((await getOtyaSession(request({"cf-access-jwt-assertion":"bad-header",cookie:"CF_Authorization="+token}))).authenticated, false);
    assert.equal(forwarded.at(-1), "Bearer bad-header");
    assert.equal((await getOtyaSession(request({cookie:"CF_Authorization="+token}))).authenticated, false);
    assert.equal(forwarded.at(-1), "Bearer "+token);
    const before = forwarded.length;
    assert.equal((await getOtyaSession(request({cookie:"CF_Authorization="+token},"atlas.otya.site"))).authenticated,false);
    assert.equal(forwarded.length,before);
  } finally { binding.fetch = original; company = previous; calls.length = 0; }
});

test("rotated OID credentials survive a downstream identity or company outage", async () => {
  const originalFetch = globalThis.__opointTestBindings.OTYA_ID.fetch;
  const originalCompanyFetch = globalThis.__opointTestBindings.OPOINT_API.fetch;
  try {
    for (const failure of ["verify", "company", "none"]) {
      let verifies = 0;
      globalThis.__opointTestBindings.OTYA_ID.fetch = async req => {
        if (new URL(req.url).pathname === "/auth/refresh") {
          assert.deepEqual(await req.json(), { refresh_token: "synthetic-refresh" });
          return Response.json({ access_token: "renewed-access", refresh_token: "rotated-refresh" });
        }
        if (++verifies === 1) return Response.json({}, { status: 401 });
        assert.equal(req.headers.get("authorization"), "Bearer renewed-access");
        if (failure === "verify") return Response.json({}, { status: 503 });
        return reply(verifiedIdentity());
      };
      globalThis.__opointTestBindings.OPOINT_API.fetch = async req => {
        assert.equal(req.headers.get("authorization"), "Bearer renewed-access");
        if (failure === "company") return Response.json({}, { status: 503 });
        return Response.json({ data: { userId: "synthetic", memberships: [] } });
      };
      const result = await getOtyaSession(sessionRequest());
      const headers = result.authenticated ? result.session.cookieHeaders : result.cookieHeaders;
      assert.match(headers.get("set-cookie"), /__Host-otya_refresh=rotated-refresh/);
      assert.doesNotMatch(headers.get("set-cookie"), /synthetic-refresh/);
      if (failure !== "none") assert.equal(result.status, 503);
      else {
        assert.equal(result.authenticated, true);
        assert.equal(result.session.refreshToken, "rotated-refresh");
      }
    }
  } finally {
    globalThis.__opointTestBindings.OTYA_ID.fetch = originalFetch;
    globalThis.__opointTestBindings.OPOINT_API.fetch = originalCompanyFetch;
  }
});



test("Atlas proxy preserves bodyless upstream responses and private cache controls", async () => {
  scope();
  try {
    for (const status of [204, 205, 304]) {
      browserResponse = () => new Response(null, { status });
      const req = new Request("https://opoint.invalid/api/otyapoint/test", {
        method: "GET", headers: { cookie: ACCESS_COOKIE + "=synthetic" }
      });
      const response = await proxyOpointRequest(req, "/v1/test");
      assert.equal(response.status, status);
      assert.equal(await response.text(), "");
      assert.match(response.headers.get("cache-control"), /no-store/);
    }
    browserResponse = () => Response.json({data: []});
    const response = await proxyOpointRequest(new Request("https://opoint.invalid/api/otyapoint/test", {
      method: "HEAD", headers: { cookie: ACCESS_COOKIE + "=synthetic" }
    }), "/v1/test");
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "");
  } finally { scope(); }
});


function productWrite(query="view=products&companyId=company-a",body={sku:"PHONE-001",name:"Phone",unitOfMeasure:"piece",costAmount:1000,sellingAmount:1500},headers={}) {
  return viewRequest(query,{method:"POST",body:JSON.stringify(body),headers:{origin:"https://opoint.invalid","sec-fetch-site":"same-origin","content-type":"application/json",...headers}});
}
test("catalog creation validates same-origin, strict scope, and field allowlist before accessing backend", async () => {
  scope();
  for (const req of [
    productWrite("view=products&companyId=company-a",undefined,{origin:"https://evil.invalid"}),
    productWrite("view=products&companyId=company-a&companyId=company-b"),
    productWrite("view=finance-records&companyId=company-a"),
    productWrite("view=products&companyId=company-a&path=/v1/staff"),
    productWrite(undefined,{sku:"PHONE-001",name:"Phone",unitOfMeasure:"piece",costAmount:1,sellingAmount:2,companyId:"other"}),
  ]) {
    calls.length=0;
    assert.ok([400,403].includes((await writeBrowserView(req)).status));
    assert.equal(calls.length,0);
  }
});
test("catalog creation denies inactive or unauthorized employees and foreign company IDs", async () => {
  for (const [role,status,companyId] of [["CASHIER","ACTIVE","company-a"],["OWNER","SUSPENDED","company-a"],["OWNER","ACTIVE","company-b"]]) {
    scope(role,status);
    const response=await writeBrowserView(productWrite("view=products&companyId="+companyId));
    assert.equal(response.status,403);
    assert.equal(browserRequests.length,0);
  }
});
test("catalog creation uses canonical API, exact company scope and projects successful response", async () => {
  scope("MANAGER");
  browserResponse=()=>Response.json({data:{id:"product-a",private:"not_returned"}},{status:201});
  const response=await writeBrowserView(productWrite());
  assert.equal(response.status,201);
  assert.deepEqual(await response.json(),{data:{id:"product-a"}});
  assert.equal(browserRequests.length,1);
  const req=browserRequests[0];
  assert.equal(new URL(req.url).pathname,"/v1/products");
  assert.equal(new URL(req.url).searchParams.get("companyId"),"company-a");
  assert.equal(req.headers.get("x-company-id"),"company-a");
  assert.deepEqual(await req.json(),{sku:"PHONE-001",name:"Phone",costAmount:1000,sellingAmount:1500,unitOfMeasure:"piece"});
});
test("catalog creation reports duplicate SKU and ambiguous failure without upstream leakage", async () => {
  scope();
  for (const [status,expected,error] of [[409,409,"product_sku_already_exists"],[423,423,"company_setup_incomplete"],[500,503,"product_creation_unconfirmed"],[201,503,"product_creation_unconfirmed"]]) {
    browserResponse=()=>Response.json({error:"private diagnostic"},{status});
    const response=await writeBrowserView(productWrite());
    assert.equal(response.status,expected);
    assert.deepEqual(await response.json(),{error});
  }
});


const {retailCheckout}=await import("../lib/server/retail-checkout.ts");

test("cash checkout refuses insecure scope, inactive membership, unreviewed prices and old backend versions",async()=>{
  identity=verifiedIdentity();
  const endpoint="https://opoint.invalid/api/otyapoint/retail-checkout?companyId=company-a&branchId=branch-a";
  const key="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const sale={action:"sale",items:[{productId:"product-a",quantity:1}],cashSessionId:"drawer-a",expectedTotalAmount:1500,cashReceived:true};
  const req=(body,origin="https://opoint.invalid",url=endpoint)=>new Request(url,{method:"POST",headers:{origin,"content-type":"application/json",cookie:ACCESS_COOKIE+"=synthetic","idempotency-key":key},body:JSON.stringify(body)});
  company={data:{userId:"synthetic",memberships:[{company_id:"company-a",status:"ACTIVE",company_status:"ACTIVE",role_key:"MANAGER"}]}};
  browserRequests.length=0;
  assert.equal((await retailCheckout(req(sale,"https://evil.invalid"))).status,403);
  assert.equal((await retailCheckout(req(sale,"https://opoint.invalid",endpoint+"&branchId=branch-b"))).status,400);
  assert.equal((await retailCheckout(req({...sale,cashReceived:false}))).status,400);
  assert.equal((await retailCheckout(req({...sale,customerSubject:"forged"}))).status,400);
  assert.equal((await retailCheckout(req({...sale,expectedTotalAmount:0}))).status,400);
  assert.equal(browserRequests.length,0);
  company.data.memberships[0].role_key="CASHIER";
  assert.equal((await retailCheckout(req(sale))).status,403);
  company.data.memberships[0].role_key="MANAGER";
  company.data.memberships[0].company_status="SETUP";
  assert.equal((await retailCheckout(req(sale))).status,423);
  company.data.memberships[0].company_status="ACTIVE";
  browserResponse=()=>Response.json({salesPostingEnabled:true});
  assert.equal((await retailCheckout(req(sale))).status,503);
  assert.deepEqual(browserRequests.map(r=>new URL(r.url).pathname),["/v1/capabilities"]);
});

test("cash checkout confines quotes, drawers, consent and recovery to private exact scoped requests",async()=>{
  identity=verifiedIdentity();
  company={data:{userId:"synthetic",memberships:[{company_id:"company-a",status:"ACTIVE",company_status:"ACTIVE",role_key:"MANAGER"}]}};
  const key="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const req=body=>new Request("https://opoint.invalid/api/otyapoint/retail-checkout?companyId=company-a&branchId=branch-a",{method:"POST",headers:{origin:"https://opoint.invalid","content-type":"application/json",cookie:ACCESS_COOKIE+"=synthetic","idempotency-key":key},body:JSON.stringify(body)});
  const sale={action:"sale",items:[{productId:"product-a",quantity:1}],cashSessionId:"drawer-a",expectedTotalAmount:1500,cashReceived:true};
  let cap=true, automatic=false, malformed=false;
  browserResponse=()=>{
    const r=browserRequests.at(-1),path=new URL(r.url).pathname;
    if(path==="/v1/capabilities")return Response.json({reviewedCashCheckout:cap,automaticCustomerReceipts:automatic});
    assert.equal(r.headers.get("x-company-id"),"company-a");assert.equal(r.headers.get("x-branch-id"),"branch-a");
    if(path==="/v1/cash/sessions")return Response.json({data:[
      {id:"drawer-a",branch_id:"branch-a",work_area:"RETAIL",status:"OPEN",opened_by:"synthetic",cash_account_name:"Main",expected_closing_amount:999},
      {id:"drawer-b",branch_id:"branch-a",work_area:"RETAIL",status:"OPEN",opened_by:"other",cash_account_name:"Other"},
      {id:"drawer-c",branch_id:"branch-b",work_area:"RETAIL",status:"OPEN",opened_by:"synthetic",cash_account_name:"Other branch"}]});
    if(path==="/v1/retail/collection-quote")return Response.json({data:{status:"QUOTE_ONLY",currency:"UGX",paymentInitiated:false,stockReserved:false,totalAmount:malformed?1600:1500,lines:[{productId:"product-a",quantity:1,name:"Product",sku:"SKU",unitPriceAmount:1500,lineTotalAmount:1500,unitCostAmount:800}]}});
    if(path==="/v1/sales")return Response.json({data:{receiptNumber:"OTY-reference",status:"COMPLETED",currency:"UGX",totalAmount:malformed?1600:1500,cashSessionId:"drawer-a",issuedReceiptId:"receipt-a",customerPhone:"private"}},{status:201});
    if(path==="/v1/retail/cash-sale-status")return Response.json({data:{receiptNumber:"OTY-reference",status:"COMPLETED",currency:"UGX",totalAmount:1500,actor_id:"private"}});
    throw new Error("unexpected");
  };
  browserRequests.length=0;
  const sessions=await retailCheckout(req({action:"sessions"}));assert.equal(sessions.status,200);assert.deepEqual(await sessions.json(),{data:[{id:"drawer-a",name:"Main"}],automaticCustomerReceipts:false});
  const quote=await retailCheckout(req({action:"quote",items:sale.items}));assert.equal(quote.status,200);assert.doesNotMatch(await quote.text(),/unitCostAmount/);
  malformed=true;assert.equal((await retailCheckout(req({action:"quote",items:sale.items}))).status,503);malformed=false;
  const noPhone=await retailCheckout(req({...sale,customerPhone:"+256700000001",customerReceiptRequested:true}));assert.equal(noPhone.status,503);
  automatic=true;
  const issued=await retailCheckout(req({...sale,customerPhone:"+256700000001",customerReceiptRequested:true}));assert.equal(issued.status,201);assert.deepEqual((await issued.json()).data,{receiptNumber:"OTY-reference",status:"COMPLETED",currency:"UGX",totalAmount:1500});
  const upstream=browserRequests.at(-1);assert.equal(upstream.headers.get("idempotency-key"),key);
  assert.deepEqual(await upstream.json(),{paymentMethod:"CASH",items:sale.items,cashSessionId:"drawer-a",expectedTotalAmount:1500,customerPhone:"+256700000001",customerReceiptRequested:true});
  const recovery=await retailCheckout(req({action:"status"}));assert.equal(recovery.status,200);assert.doesNotMatch(await recovery.text(),/actor_id|private/);
  assert.equal(browserRequests.at(-1).headers.get("idempotency-key"),key);
  malformed=true;assert.equal((await retailCheckout(req(sale))).status,503);
});

test("overview shows primary tasks without exposing secondary navigation as home actions", async () => {
  const {workspaceDestinations,workspaceHomeActions,resolveWorkspaceSection}=await import("../app/workspace/workspace-navigation.ts");
  const owner=workspaceDestinations({active:true,manage:true,finance:true,setup:true});
  const home=workspaceHomeActions(owner);
  assert.deepEqual(home.map(x=>x.id),["purchases","catalog","finance","staff"]);
  assert.ok(home.every(x=>!x.label.toLowerCase().includes("receipt")));
  for(const id of ["duties","invitations","activation"]){
    assert.equal(home.some(x=>x.id===id),false);
    assert.equal(resolveWorkspaceSection("#workspace-"+id,owner),id);
  }
  const cashier=workspaceDestinations({active:true,manage:false,finance:false,setup:false});
  assert.deepEqual(workspaceHomeActions(cashier).map(x=>x.id),["purchases","catalog"]);
  assert.equal(resolveWorkspaceSection("#workspace-finance",cashier),"overview");
});

test("browser print fetches current scoped receipt and refuses stale or voided copies", async () => {
  const { fetchCurrentCustomerReceipt } = await import("../app/workspace/customer-receipt-print.ts");
  const reference = "TX-123";
  const receipt = { reference, total: 2500 };
  const record = { receiptNumber: reference, saleStatus: "COMPLETED", paymentState: "CASH_RECORDED",
    paymentMethod: "CASH", receiptStatus: "ISSUED", totalAmount: 2500, customerReceipt: receipt };
  const controller = new AbortController();
  let data = record, status = 200, calls = 0;
  const request = async (path, options) => {
    calls++;
    const url = new URL(path, "https://atlas.invalid");
    assert.equal(url.pathname, "/api/otyapoint/browser-views");
    assert.equal(url.searchParams.get("companyId"), "company-a");
    assert.equal(url.searchParams.get("branchId"), "branch-a");
    assert.equal(url.searchParams.get("receipt"), reference);
    assert.equal(url.searchParams.get("view"), "purchase-lookup");
    assert.equal(options.method, "GET");
    assert.equal(options.cache, "no-store");
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.signal, controller.signal);
    return Response.json({data}, {status});
  };
  const check = () => fetchCurrentCustomerReceipt("company-a", "branch-a", reference, controller.signal, request);
  assert.deepEqual(await check(), receipt);
  for (const invalid of [{...record, receiptStatus:"VOIDED"}, {...record, paymentState:"REVERSAL_REVIEW"},
    {...record, receiptNumber:"TX-456"}, {...record, customerReceipt:{...receipt,total:1}}, {...record, customerReceipt:null}]) {
    data=invalid; assert.equal(await check(), null);
  }
  data=record; status=403; assert.equal(await check(), null);
  status=200; controller.abort(); assert.equal(await check(),null);
  assert.equal(calls,8);
});

test("guest notification checks explicit consent and capability, and never forwards arbitrary text or response secrets",async()=>{
  identity=verifiedIdentity();
  company={data:{userId:"synthetic",memberships:[{company_id:"company-a",status:"ACTIVE",company_status:"ACTIVE",role_key:"MANAGER"}]}};
  const request=(body,origin="https://opoint.invalid")=>new Request("https://opoint.invalid/api/otyapoint/retail-checkout?companyId=company-a&branchId=branch-a",{method:"POST",headers:{origin,"content-type":"application/json",cookie:ACCESS_COOKIE+"=synthetic"},body:JSON.stringify(body)});
  const action={action:"guest-notice",receiptReference:"OTY-fixture",phone:"+256700000001",customerConfirmed:true,phoneConfirmed:true};
  let enabled=false;
  browserResponse=()=>{
    const r=browserRequests.at(-1), path=new URL(r.url).pathname;
    if(path==="/v1/capabilities")return Response.json({reviewedCashCheckout:true,guestReceiptSms:enabled});
    assert.equal(path,"/v1/retail/guest-receipt-notice");
    assert.equal(r.headers.get("x-company-id"),"company-a");
    assert.equal(r.headers.get("x-branch-id"),"branch-a");
    assert.equal(r.headers.has("idempotency-key"),false);
    return Response.json({data:{status:"ACCEPTED",phone:"private",token:"private"}});
  };
  browserRequests.length=0;
  assert.equal((await retailCheckout(request({...action,customerConfirmed:false}))).status,400);
  assert.equal((await retailCheckout(request({...action,phoneConfirmed:false}))).status,400);
  assert.equal((await retailCheckout(request({...action,message:"arbitrary"}))).status,400);
  assert.equal((await retailCheckout(request(action,"https://evil.invalid"))).status,403);
  assert.equal(browserRequests.length,0);
  assert.equal((await retailCheckout(request(action))).status,503);
  assert.deepEqual(browserRequests.map(r=>new URL(r.url).pathname),["/v1/capabilities"]);
  enabled=true;
  const accepted=await retailCheckout(request(action));
  assert.equal(accepted.status,200);
  assert.deepEqual(await accepted.json(),{data:{status:"ACCEPTED"}});
  assert.deepEqual(await browserRequests.at(-1).json(),{channel:"PRINT_SMS",receiptReference:action.receiptReference,phone:action.phone,customerConfirmed:true,phoneConfirmed:true});
});
