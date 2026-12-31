import worker from "./index.mjs";
import { verifySandboxAccess } from "./sandbox-access.mjs";
import { handleQuicktellerStagingWebhook } from "./quickteller-webhook.mjs";

// The normal acceptance surface remains narrow. The explicit company sandbox
// permits synthetic management exercises only, using the same Atlas authorization.
const SANDBOX_READ = new Set(["/v1/me","/v1/me/pending-memberships","/v1/me/work-assignments","/v1/branches","/v1/products","/v1/overview","/v1/customers","/v1/suppliers","/v1/categories","/v1/stock","/v1/sales","/v1/cash/accounts","/v1/cash/sessions","/v1/purchases","/v1/expenses","/v1/reconciliation","/v1/ledger/entries","/v1/payment-intents","/v1/agency/operations","/v1/billers","/v1/integrations","/v1/staff","/v1/staff/work-assignments","/v1/staff/invitations","/v1/governance/activation-readiness","/v1/governance/legal-profile","/v1/finance/overview","/v1/finance/records","/v1/retail/purchase-lookup"]);
const SANDBOX_WRITE = new Set(["/v1/branches","/v1/products","/v1/retail/collection-quote","/v1/cash/accounts","/v1/cash/sessions","/v1/stock/opening","/v1/sales"]);
const UN_SCOPED = new Set(["/v1/me","/v1/me/pending-memberships","/v1/me/work-assignments","/v1/capabilities"]);
const reject = (error,status) => Response.json({error},{status,headers:{"cache-control":"private, no-store","x-content-type-options":"nosniff"}});
const syntheticId = /^(?:synthetic-[a-z0-9-]{1,60}|oid-fixture-[0-9]{1,8})$/;
const syntheticEmail = /^[a-z0-9._-]+@(?:local\.invalid|example\.test)$/;

async function sandboxReady(env) {
  if (!/^synthetic-[a-z0-9-]{1,60}$/.test(env.STAGING_REHEARSAL_COMPANY_ID || "")) return false;
  try {
    const rows=await env.DB.prepare("SELECT id,slug FROM companies LIMIT 2").all();
    return rows.results?.length===1 && rows.results[0].id===env.STAGING_REHEARSAL_COMPANY_ID && rows.results[0].slug==="otya-sandbox";
  } catch { return false; }
}

export default {
  async fetch(request, env) {
    const sandbox = env.STAGING_OPERATIONS_REHEARSAL_ENABLED === "true";
    const accessLogin = env.ATLAS_SANDBOX_ACCESS_ENABLED === "true";
    const oidLogin = env.ATLAS_SANDBOX_OID_ENABLED === "true";
    if (env.ENVIRONMENT !== "staging" || (accessLogin && !sandbox) || (oidLogin && (!sandbox || accessLogin || typeof env.OID_STAGING_DASHBOARD_TOKEN !== "string" || env.OID_STAGING_DASHBOARD_TOKEN.length < 32 || env.OID_STAGING_DASHBOARD_TOKEN.length > 128 || env.OID_STAGING_DASHBOARD_TOKEN === env.OID_STAGING_ACCESS_TOKEN)) ||
        ["PAYMENT_EXECUTION_ENABLED", "PROVIDER_EXECUTION_ENABLED", "AI_ENABLED",
         "PHONE_VERIFICATION_ENABLED", "ACCOUNT_EVENT_EMAIL_ENABLED"]
          .some(name => env[name] !== "false") ||
        typeof env.OID_STAGING_ACCESS_TOKEN !== "string" ||
        env.OID_STAGING_ACCESS_TOKEN.length < 32 || !env.OID?.fetch ||
        (sandbox && ["CLIENT_AUTOMATIC_RECEIPTS_ENABLED","CLIENT_RECEIPT_HISTORY_ENABLED","AGENCY_RECORDING_ENABLED","QUICKTELLER_WEBHOOK_MONITORING_ENABLED"].some(name=>env[name]==="true"))) {
      return reject("staging_configuration_invalid", 503);
    }
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/v1/webhooks/quickteller") {
      return sandbox ? reject("sandbox_provider_execution_disabled",404) : handleQuicktellerStagingWebhook(request, env);
    }
    if (!sandbox) {
      if (request.method !== "GET") return reject("method_not_allowed", 405);
      if (!["/health", "/v1/me"].includes(path)) return reject("staging_route_not_enabled", 404);
    } else if (request.method === "GET" && path === "/health") {
      return worker.fetch(request,env);
    } else {
      const permitted = (request.method === "GET" && (SANDBOX_READ.has(path)||path==="/v1/capabilities")) ||
        (request.method === "POST" && (SANDBOX_WRITE.has(path)||/^\/v1\/cash\/sessions\/[A-Za-z0-9._:-]{1,80}\/(?:submit|review)$/.test(path)));
      if (!permitted) return reject("sandbox_route_not_enabled",404);
      if (!await sandboxReady(env)) return reject("sandbox_company_not_ready",503);
      if (path==="/v1/capabilities") return Response.json({product:"Opoint",displayName:"Atlas",sandbox:true,rehearsal:true,syntheticRecordsOnly:true,salesPostingEnabled:true,openingStockEnabled:true,cashMovementEnabled:true,journalPostingEnabled:true,paymentsEnabled:false,providerExecutionEnabled:false,aiAssistantEnabled:false,phoneVerificationEnabled:false,agencyOperationsEnabled:false,agencyRecordingEnabled:false,billPaymentsEnabled:false,airtimeAndDataEnabled:false,efrisSubmissionEnabled:false,walletEnabled:false},{headers:{"cache-control":"private, no-store"}});
      if (!UN_SCOPED.has(path)) {
        const header=request.headers.get("x-company-id");
        const query=url.searchParams.getAll("companyId");
        if (query.length>1 || (header && header!==env.STAGING_REHEARSAL_COMPANY_ID) || (query.length && query[0]!==env.STAGING_REHEARSAL_COMPANY_ID) || (!header&&!query.length)) return reject("sandbox_company_access_denied",403);
      }
    }
    const oid = env.OID;
    return worker.fetch(request, {
      ...env,
      OID: {
        async fetch(upstream) {
          if (upstream.method !== "GET" || new URL(upstream.url).pathname !== "/auth/verify") {
            return reject("staging_identity_route_not_enabled", 403);
          }
          if (accessLogin) {
            const bearer = upstream.headers.get("authorization") || "";
            if (!bearer.startsWith("Bearer ") || !await verifySandboxAccess(bearer.slice(7), env)) return reject("sandbox_identity_required",403);
            // Explicitly approved Access owner maps to the fixed fictional fixture; no production identity or JWT is issued.
            return Response.json({ok:true,user_id:"synthetic-owner",email:"owner@local.invalid",email_verified:true});
          }
          const headers = new Headers(upstream.headers);
          if (oidLogin) headers.set("x-oid-staging-dashboard-token",env.OID_STAGING_DASHBOARD_TOKEN);
          else headers.set("x-oid-staging-token", env.OID_STAGING_ACCESS_TOKEN);
          const response=await oid.fetch(new Request(upstream, { headers }));
          if (!sandbox || !response.ok) return response;
          // Test accounts cannot resolve to production OID identities. The
          // real owner still needs an approved staging session broker.
          try {
            const claims=await response.json();
            if (oidLogin) {
              if (claims?.ok!==true || claims.user_id!=="synthetic-owner" || claims.email_verified!==true) return reject("sandbox_identity_required",403);
              return Response.json({ok:true,user_id:"synthetic-owner",email:"owner@local.invalid",email_verified:true});
            }
            if(claims?.ok!==true || !syntheticId.test(claims.user_id||"") || !syntheticEmail.test(claims.email||"") || claims.email_verified!==true) return reject("sandbox_identity_required",403);
            return Response.json({ok:true,user_id:claims.user_id,email:claims.email,email_verified:true});
          } catch {return reject("sandbox_identity_required",403);}
        },
      },
    });
  },
};
