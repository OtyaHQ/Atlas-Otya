// Private synthetic recovery rehearsal only. No Cloudflare runtime, public
// listener, jobs, or provider execution; branch writes require explicit synthetic mode.
import { createServer } from "node:http";
import { realpathSync, statSync, mkdirSync, rmdirSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { openRehearsalDatabase } from "./sqlite-d1.mjs";
import worker from "../src/index.mjs";
import { readJsonObject } from "../src/http-input.mjs";

const allowed = new Set(["/health", "/v1/capabilities", "/v1/me", "/v1/branches", "/v1/products", "/v1/overview", "/v1/ledger/entries", "/v1/staff", "/v1/me/work-assignments", "/v1/sales", "/v1/retail/purchase-lookup"]);
const headersToForward = ["authorization", "x-company-id", "x-branch-id"];
const maxIdentityBytes = 16384;
const failure = (status, error) => Response.json({ error }, { status });

export function oidVerificationBinding(origin, fetchImpl = fetch, {receiptIdentity=false}={}) {
  const url = new URL(origin);
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
      !(url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1"))) {
    throw new Error("OID must be an explicit HTTPS origin or IPv4 loopback HTTP origin");
  }
  if(receiptIdentity&&(url.protocol!=="http:"||url.hostname!=="127.0.0.1"||!url.port))throw new Error("Receipt identity rehearsal needs a local OID origin");
  return Object.freeze({
    async fetch(req) {
      const statusRequest=receiptIdentity&&req.method==="GET"&&req.url==="https://oid/auth/client/onboarding/status";
      const receiptLookup=receiptIdentity&&req.method==="POST"&&req.url==="https://oid/internal/atlas/receipt-recipient";
      if(!statusRequest&&!receiptLookup&&(req.method!=="GET"||req.url!=="https://oid/auth/verify"))return failure(503,"identity_service_unavailable");
      try {
        const headers={authorization:req.headers.get("authorization")||"",accept:"application/json"};
        let body;
        if(receiptLookup){
          const token=req.headers.get("x-otya-service-token")||"";
          if(req.headers.get("x-otya-service")!=="atlas-receipts"||!/^[a-f0-9]{64}$/.test(token))return failure(403,"service_not_allowed");
          const parsed=await readJsonObject(req,1024);
          if(parsed.error)return failure(400,"invalid_request");
          body=JSON.stringify(parsed.value);
          Object.assign(headers,{"content-type":"application/json","x-otya-service":"atlas-receipts","x-otya-service-token":token});
        }
        const endpoint=new URL(new URL(req.url).pathname,url);
        const result = await fetchImpl(endpoint, {
          method:req.method,redirect:"error",signal:AbortSignal.timeout(5000),headers,...(body?{body}:{}),
        });
        if (!result.ok) {
          await result.body?.cancel();
          return failure([401, 403].includes(result.status) ? 401 : 503, "identity_verification_failed");
        }
        if (!result.body || !/^application\/json(?:\s*;|$)/i.test(result.headers.get("content-type") || "")) {
          await result.body?.cancel();
          return failure(503, "identity_service_unavailable");
        }
        const reader = result.body.getReader();
        let size = 0;
        const chunks = [];
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > maxIdentityBytes) { await reader.cancel(); return failure(503, "identity_service_unavailable"); }
            chunks.push(Buffer.from(value));
          }
          return Response.json(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } finally { reader.releaseLock(); }
      } catch { return failure(503, "identity_service_unavailable"); }
    },
  });
}

export function createReadOnlyAtlasHost(options) { return createAtlasHost({...options, branchManagement:false,catalogManagement:false}); }
export function createBranchManagementAtlasHost(options) { return createAtlasHost({...options, branchManagement:true}); }
function createAtlasHost({ database, oidOrigin, fetchImpl, branchManagement, catalogManagement=false,receiptHistory=false }) {
  const file = realpathSync(database);
  if (!statSync(file).isFile()) throw new Error("An existing SQLite rehearsal file is required");
  if(receiptHistory&&branchManagement)throw new Error("Receipt history rehearsal is read-only");
  const identity = oidVerificationBinding(oidOrigin, fetchImpl,{receiptIdentity:receiptHistory});
  let lock;
  if(branchManagement){
    const info=statSync(file),root=statSync(dirname(file));
    if(info.nlink!==1||info.uid!==process.getuid()||(info.mode&0o077)||root.uid!==process.getuid()||(root.mode&0o077)||new URL(oidOrigin).hostname!=="127.0.0.1")throw new Error("Private synthetic writer requires private file, directory and local OID");
    lock=file+".writer";mkdirSync(lock,{mode:0o700});
  }
  const OID=branchManagement?Object.freeze({async fetch(req){
    const result=await identity.fetch(req);if(!result.ok)return result;
    const value=await result.json();
    return /^synthetic-[a-z0-9-]+$/.test(value.user_id||"")&&/^synthetic-[a-z0-9-]+@local\.invalid$/.test(value.email||"")?Response.json(value):failure(403,"synthetic_identity_required");
  }}):identity;
  let db;
  try{db=openRehearsalDatabase(file,{readOnly:!branchManagement});}catch(e){if(lock)rmdirSync(lock);throw e;}
  try {
    if (!db.sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='_atlas_rehearsal_marker'").get()
      || db.sqlite.prepare("SELECT version FROM _atlas_rehearsal_marker").get()?.version !== 1) throw new Error("Synthetic Atlas rehearsal marker required");
    if(branchManagement&&db.sqlite.prepare("SELECT 1 FROM staff_memberships WHERE identity_subject NOT LIKE 'synthetic-%' LIMIT 1").get())throw new Error("Non-synthetic membership");
    if(receiptHistory&&db.sqlite.prepare("SELECT 1 FROM customer_receipt_owners WHERE identity_subject NOT LIKE 'synthetic-%' LIMIT 1").get())throw new Error("Non-synthetic receipt owner");
  } catch (error) { db.close();if(lock)rmdirSync(lock);throw error; }
  const env = Object.freeze({ DB: db.DB, OID, PAYMENT_EXECUTION_ENABLED: "false", PROVIDER_EXECUTION_ENABLED: "false",
    PHONE_VERIFICATION_ENABLED: "false", ACCOUNT_EVENT_EMAIL_ENABLED: "false",
    CLIENT_RECEIPT_HISTORY_ENABLED:receiptHistory?"true":"false",CLIENT_AUTOMATIC_RECEIPTS_ENABLED:"false" });
  const server = createServer({ maxHeaderSize: 16384, requestTimeout: 10000, headersTimeout: 5000 }, async (req, res) => {
    let response;
    try {
      const host = "127.0.0.1:" + server.address().port;
      if (req.socket.remoteAddress !== "127.0.0.1" || req.headers.host !== host) response = failure(403, "loopback_only");
      else if (req.method !== "GET" && !(branchManagement && req.method==="POST" && (req.url==="/v1/branches"||(catalogManagement===true&&req.url==="/v1/products")))) response = failure(405, "read_only");
      else if (req.headers["transfer-encoding"] || (req.method==="GET" && req.headers["content-length"] && req.headers["content-length"] !== "0") || Number(req.headers["content-length"]||0)>8192) response = failure(400, "body_not_allowed");
      else if (!req.url?.startsWith("/") || req.url.startsWith("//") || req.url.length > 2048 || /[\\#]/.test(req.url)) response = failure(400, "invalid_request");
      else {
        const target = new URL(req.url, "http://" + host);
        if ((!allowed.has(target.pathname)&&!(receiptHistory&&target.pathname==="/v1/client/receipts")) || req.url.split("?")[0] !== target.pathname) response = failure(404, "not_found");
        else if (target.pathname === "/v1/capabilities") response = Response.json({
          product: "Atlas", rehearsal: true, readOnly: !branchManagement, branchManagementEnabled:branchManagement, ...(catalogManagement===true&&branchManagement?{catalogManagementEnabled:true}:{}), paymentsEnabled: false, providerExecutionEnabled: false,
          salesPostingEnabled: false, journalPostingEnabled: false, cashMovementEnabled: false, openingStockEnabled: false,
          phoneVerificationEnabled: false, aiAssistantEnabled: false, agencyOperationsEnabled: false,
          billPaymentsEnabled: false, airtimeAndDataEnabled: false, efrisSubmissionEnabled: false,
        });
        else {
          const headers = new Headers();
          for (const name of [...headersToForward,"content-type","idempotency-key"]) {
            const values = req.headersDistinct[name];
            if (values?.length > 1) throw new Error("duplicate header");
            if (values?.length === 1) headers.set(name, values[0]);
          }
          const chunks=[];let size=0;
          for await(const chunk of req){size+=chunk.length;if(size>8192)throw new Error("Request too large");chunks.push(chunk);}
          if(req.method==="GET"&&size)throw new Error("Unexpected body");
          response=await worker.fetch(new Request(target,{method:req.method,headers,...(size?{body:Buffer.concat(chunks)}:{})}),env);
        }
      }
    } catch { response = failure(400, "invalid_request"); }
    res.writeHead(response.status, { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store",
      "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; frame-ancestors 'none'", "referrer-policy": "no-referrer" });
    res.end(await response.text());
  });
  server.maxRequestsPerSocket = 100;
  server.maxConnections = 32;
  let closed=false,closing;
  const closeDb=()=>{if(!closed){closed=true;db.close();if(lock)rmdirSync(lock);}};
  server.once("close", closeDb);
  return Object.freeze({
    async listen(port = 0) {
      if(closed||closing||server.listening)throw new Error("Atlas host is closed or already listening");
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => { server.off("error", reject); resolve(); });
      });
      return "http://127.0.0.1:" + server.address().port;
    },
    close() {
      return closing??=(async()=>{
        if (!server.listening) { closeDb(); return; }
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      })();
    },
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [ack, database, oidOrigin, portString = "8788"] = process.argv.slice(2);
  if (!["--synthetic-rehearsal","--synthetic-branch-management","--synthetic-catalog-management"].includes(ack) || !database || !oidOrigin || !/^\d+$/.test(portString) || Number(portString) < 1 || Number(portString) > 65535) {
    console.error("Usage: node backend/portable/http-host.mjs --synthetic-rehearsal <existing-synthetic.sqlite> <oid-origin> [port]");
    process.exitCode = 1;
  } else {
    let host;
    try {
      host = (ack==="--synthetic-rehearsal"?createReadOnlyAtlasHost:createBranchManagementAtlasHost)({ database, oidOrigin,catalogManagement:ack==="--synthetic-catalog-management" });
      const origin=await host.listen(Number(portString));
      for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => host.close().catch(() => { process.exitCode = 1; }));
      console.log("Atlas synthetic rehearsal: " + origin);
    } catch {
      await host?.close().catch(() => {});
      console.error("Unable to start Atlas rehearsal; check file, identity origin and port.");
      process.exitCode = 1;
    }
  }
}
