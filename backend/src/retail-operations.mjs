import { PURCHASE_LOOKUP_SQL, normalizePurchaseReference, projectPurchaseLookup } from "./purchase-lookup.mjs";
import { receiptIdentity } from "./receipt-identity.mjs";
import { normalizeReceiptPhone, prepareReceiptRouting, resolveReceiptRecipient, receiptOwnerStatement } from "./customer-receipt-automatic.mjs";
import { calculateSaleAmounts } from "./sales.mjs";
import { normalizeRetailQuoteRequest, createRetailQuote, projectCashSaleReceipt } from "./retail-collection.mjs";
import { validateJournalLines } from "./ledger.mjs";
import { canPerformWorkAreaWrite } from "./work-assignments.mjs";
import { readJsonObject as readJson } from "./http-input.mjs";

const MAX_UGX = 1_000_000_000_000;
const exactId = value => typeof value === "string" && /^[A-Za-z0-9._:-]{1,80}$/.test(value) ? value : null;
const clean = (value, max = 160) => typeof value === "string"
  ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max)
  : "";

function json(body, status = 200, requestId = undefined) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
      ...(requestId ? { "x-request-id": requestId } : {}),
    },
  });
}

async function sha256(value) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(value))));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

function idempotencyKey(request) {
  const key = request.headers.get("idempotency-key") || "";
  return /^[A-Za-z0-9._:-]{8,80}$/.test(key) ? key : "";
}

async function replayOrConflict(db, companyId, scope, key, fingerprint, requestId) {
  const prior = await db.prepare(
    "SELECT request_fingerprint,response_status,response_body_json FROM idempotency_records WHERE company_id=?1 AND operation_scope=?2 AND idempotency_key=?3 LIMIT 1"
  ).bind(companyId, scope, key).first();
  if (!prior) return { replay: false };
  if (prior.request_fingerprint !== fingerprint) {
    return { response: json({ error: "idempotency_key_payload_conflict", requestId }, 409, requestId) };
  }
  try {
    const stored = JSON.parse(prior.response_body_json);
    // Old idempotency records can contain costAmount; redact on replay too.
    const body = scope === "RETAIL_CASH_SALE" ? { data: projectCashSaleReceipt(stored.data) } : stored;
    return { response: json({ ...body, idempotentReplay: true }, Number(prior.response_status) || 200, requestId) };
  } catch {
    return { response: json({ error: "idempotency_record_corrupt", requestId }, 500, requestId) };
  }
}

function idempotencyStatement(db, { companyId, scope, key, fingerprint, status, body, resourceType, resourceId }) {
  return db.prepare(
    "INSERT INTO idempotency_records (id,company_id,operation_scope,idempotency_key,request_fingerprint,response_status,response_body_json,resource_type,resource_id) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)"
  ).bind(crypto.randomUUID(), companyId, scope, key, fingerprint, status, JSON.stringify(body), resourceType, resourceId);
}

// A batch can commit even if an UPDATE matched zero rows. Reserve the response
// only when the server-observed cash session remains current. A stale, closed
// or missing row causes a NOT NULL failure and rolls back the whole D1 batch.
function guardedCashSubmissionStatement(db, { companyId, branchId, sessionId, expected, key, fingerprint, body }) {
  return db.prepare(
    "INSERT INTO idempotency_records (id,company_id,operation_scope,idempotency_key,request_fingerprint,response_status,response_body_json,resource_type,resource_id) VALUES (?1,?2,CASE WHEN EXISTS (SELECT 1 FROM cash_sessions WHERE company_id=?2 AND id=?9 AND branch_id=?10 AND status='OPEN' AND expected_closing_amount=?11) THEN ?3 ELSE NULL END,?4,?5,?6,?7,?8,?9)"
  ).bind(crypto.randomUUID(), companyId, "CASH_SESSION_SUBMIT:" + sessionId, key, fingerprint, 200, JSON.stringify(body), "CASH_SESSION", sessionId, branchId, expected);
}

function auditStatement(db, { companyId, actorId, action, entityType, entityId, reason, requestId, before, after }) {
  return db.prepare(
    "INSERT INTO audit_events (id,company_id,actor_id,action,entity_type,entity_id,reason,request_id,before_state_json,after_state_json) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)"
  ).bind(
    crypto.randomUUID(), companyId, actorId, action, entityType, entityId,
    reason ?? null, requestId, before ? JSON.stringify(before) : null,
    after ? JSON.stringify(after) : null,
  );
}

function retailPermission(area, privileged, allowedDutyRoles = ["OPERATOR", "SUPERVISOR", "APPROVER"]) {
  return privileged || canPerformWorkAreaWrite(area.assignment, allowedDutyRoles);
}

export function normalizeSerial(value) {
  if (typeof value!=="string") return null;
  const normalized=value.trim().toUpperCase();
  return /^[A-Z0-9][A-Z0-9._:-]{2,63}$/.test(normalized) ? normalized : null;
}

export function validateRetailSaleRequest(body) {
  if (clean(body?.paymentMethod, 24).toUpperCase() !== "CASH") {
    return { error: "payment_method_not_enabled", status: 422 };
  }
  const cashSessionId = exactId(body?.cashSessionId);
  if (!cashSessionId) return { error: "cash_session_required", status: 400 };
  if (!Array.isArray(body?.items) || body.items.length < 1 || body.items.length > 40) {
    return { error: "sale_requires_1_to_40_lines", status: 400 };
  }
  const seen = new Set();
  const items = [];
  for (const line of body.items) {
    const productId = exactId(line?.productId);
    const quantity = line?.quantity;
    if (!productId || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10_000 || seen.has(productId)) {
      return { error: "invalid_sale_items", status: 400 };
    }
    seen.add(productId);
    let serials;
    if(line.serials!==undefined) {
      if(!Array.isArray(line.serials) || line.serials.length!==quantity || line.serials.length>40) return {error:"invalid_sale_serials",status:400};
      serials=line.serials.map(normalizeSerial);
      if(serials.some(x=>!x) || new Set(serials).size!==serials.length) return {error:"invalid_sale_serials",status:400};
      serials.sort();
    }
    items.push({ productId, quantity, ...(serials ? {serials} : {}) });
  }
  const allSerials=items.flatMap(item=>item.serials||[]);
  if(allSerials.length>40 || new Set(allSerials).size!==allSerials.length) return {error:"invalid_sale_serials",status:400};
  const customerId = body?.customerId == null || body.customerId === "" ? null : exactId(body.customerId);
  if (body?.customerId != null && body.customerId !== "" && !customerId)
    return { error: "invalid_customer_reference", status: 400 };
  if (['customerSubject','identitySubject','recipientSubject'].some(key => Object.hasOwn(body,key)))
    return { error: 'customer_identity_must_be_resolved', status: 400 };
  const hasPhone = body?.customerPhone != null && body.customerPhone !== "";
  const customerPhone = hasPhone ? normalizeReceiptPhone(body.customerPhone) : null;
  if ((hasPhone && (!customerPhone || body.customerReceiptRequested !== true)) ||
      (!hasPhone && body.customerReceiptRequested === true))
    return { error: 'verified_customer_receipt_request_required', status: 400 };
  const tenderedAmount = body?.tenderedAmount;
  if (tenderedAmount !== undefined && (!Number.isSafeInteger(tenderedAmount) || tenderedAmount <= 0 || tenderedAmount > MAX_UGX))
    return {error:"invalid_cash_tender",status:400};
  return { value: { cashSessionId, items, customerId, ...(customerPhone ? {customerPhone} : {}), ...(tenderedAmount === undefined ? {} : {tenderedAmount}) } };
}

export function calculateCashDifference(expected, counted) {
  if (!Number.isSafeInteger(expected) || expected < 0 || expected > MAX_UGX
    || !Number.isSafeInteger(counted) || counted < 0 || counted > MAX_UGX) {
    return { ok: false, error: "cash_amounts_must_be_whole_ugx" };
  }
  return { ok: true, difference: counted - expected };
}

async function requireWorkArea(request, membership, context, workArea, allowedRoles, allowedDutyRoles = ["OPERATOR", "SUPERVISOR", "APPROVER"]) {
  if (!allowedRoles.includes(membership.role_key)) {
    return { response: json({ error: workArea.toLowerCase() + "_role_required", requestId: context.requestId }, 403, context.requestId) };
  }
  if (!context.scopedBranchId) {
    return { response: json({ error: "branch_selection_required", requestId: context.requestId }, 400, context.requestId) };
  }
  const area = await context.requireArea(workArea);
  if (area.response) return { response: area.response };
  if (!retailPermission(area, context.privileged, allowedDutyRoles)) {
    return { response: json({ error: workArea.toLowerCase() + "_duty_role_insufficient", requestId: context.requestId }, 403, context.requestId) };
  }
  return { area };
}

export function normalizeCashAccountRequest(body) {
  const accountType = clean(body?.accountType, 24).toUpperCase();
  const workArea = clean(body?.workArea, 24).toUpperCase();
  const providerCode = clean(body?.providerCode, 32).toUpperCase();
  const branchId = clean(body?.branchId, 80);
  const displayName = clean(body?.displayName, 120);
  if (!["CASH_DRAWER", "PROVIDER_FLOAT"].includes(accountType)) {
    return { error: "unsupported_cash_account_type" };
  }
  if (!["RETAIL", "MOBILE_MONEY"].includes(workArea)) return { error: "invalid_cash_account_work_area" };
  if (displayName.length < 3) return { error: "cash_account_display_name_required" };
  if (accountType === "PROVIDER_FLOAT"
    && (workArea !== "MOBILE_MONEY" || !["AIRTEL_MONEY", "MTN_MOMO"].includes(providerCode))) {
    return { error: "provider_float_requires_matching_mobile_money_provider" };
  }
  if (accountType === "CASH_DRAWER" && providerCode) return { error: "cash_drawer_must_not_have_provider_code" };
  return { value: { accountType, workArea, providerCode: providerCode || null, branchId: branchId || null, displayName } };
}

async function createCashAccount(request, env, identity, membership, context) {
  if (!context.privileged || !["OWNER", "ADMIN"].includes(membership.role_key)) {
    return json({ error: "owner_or_admin_required", requestId: context.requestId }, 403, context.requestId);
  }
  const parsed = await readJson(request, 4096);
  if (parsed.error) return json({ error: parsed.error, requestId: context.requestId }, parsed.status, context.requestId);
  const normalized = normalizeCashAccountRequest(parsed.value);
  if (normalized.error) return json({ error: normalized.error, requestId: context.requestId }, 400, context.requestId);
  const input = normalized.value;
  const branchId = input.branchId || context.scopedBranchId;
  if (!branchId) return json({ error: "branch_selection_required", requestId: context.requestId }, 400, context.requestId);
  const branch = await env.DB.prepare(
    "SELECT id FROM branches WHERE company_id=?1 AND id=?2 AND status='ACTIVE' LIMIT 1"
  ).bind(context.companyId, branchId).first();
  if (!branch) return json({ error: "active_branch_required", requestId: context.requestId }, 404, context.requestId);

  const key = idempotencyKey(request);
  if (!key) return json({ error: "idempotency_key_required", requestId: context.requestId }, 400, context.requestId);
  const fingerprint = await sha256(JSON.stringify({ ...input, branchId }));
  const replay = await replayOrConflict(env.DB, context.companyId, "CASH_ACCOUNT_CREATE", key, fingerprint, context.requestId);
  if (replay.response) return replay.response;

  const accountId = crypto.randomUUID();
  const ledgerAccountId = crypto.randomUUID();
  const suffix = accountId.slice(0, 8).toUpperCase();
  const accountCode = input.accountType === "PROVIDER_FLOAT"
    ? "FLOAT-" + input.providerCode.replace("_MONEY", "") + "-" + suffix
    : (input.workArea === "RETAIL" ? "RETAIL-CASH-" : "MM-CASH-") + suffix;
  const ledgerCode = "ASSET-" + accountCode;
  const resultBody = {
    data: {
      id: accountId, companyId: context.companyId, branchId,
      ledgerAccountId, accountCode, ledgerAccountCode: ledgerCode,
      accountType: input.accountType, workArea: input.workArea,
      providerCode: input.providerCode, displayName: input.displayName,
      currency: "UGX", status: "ACTIVE",
    },
  };
  try {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO ledger_accounts (id,company_id,account_code,name,account_type,normal_balance,currency,is_system,status) VALUES (?1,?2,?3,?4,'ASSET','DEBIT','UGX',0,'ACTIVE')"
      ).bind(ledgerAccountId, context.companyId, ledgerCode, input.displayName + " ledger"),
      env.DB.prepare(
        "INSERT INTO cash_accounts (id,company_id,branch_id,ledger_account_id,account_type,provider_code,account_code,display_name,currency,status,work_area) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,'UGX','ACTIVE',?9)"
      ).bind(accountId, context.companyId, branchId, ledgerAccountId, input.accountType, input.providerCode, accountCode, input.displayName, input.workArea),
      auditStatement(env.DB, {
        companyId: context.companyId, actorId: identity.userId, action: "CASH_ACCOUNT_CREATED",
        entityType: "CASH_ACCOUNT", entityId: accountId, reason: "Created " + input.workArea + " " + input.accountType,
        requestId: context.requestId, before: null, after: resultBody.data,
      }),
      idempotencyStatement(env.DB, {
        companyId: context.companyId, scope: "CASH_ACCOUNT_CREATE", key, fingerprint,
        status: 201, body: resultBody, resourceType: "CASH_ACCOUNT", resourceId: accountId,
      }),
    ]);
    return json(resultBody, 201, context.requestId);
  } catch (error) {
    const existing = await replayOrConflict(env.DB, context.companyId, "CASH_ACCOUNT_CREATE", key, fingerprint, context.requestId);
    if (existing.response) return existing.response;
    const message = String(error?.message || "");
    if (message.includes("UNIQUE constraint failed")) return json({ error: "cash_account_code_conflict_retry", requestId: context.requestId }, 409, context.requestId);
    console.error("[opoint] cash account creation failed", { type: error?.name || "Error" });
    return json({ error: "cash_account_create_failed", requestId: context.requestId }, 500, context.requestId);
  }
}

async function openCashSession(request, env, identity, membership, context) {
  const parsed = await readJson(request, 4096);
  if (parsed.error) return json({ error: parsed.error, requestId: context.requestId }, parsed.status, context.requestId);
  const accountId = clean(parsed.value.cashAccountId, 80);
  const openingAmount = parsed.value.openingAmount;
  const reason = clean(parsed.value.reason, 240) || "Cash session opened";
  if (!accountId || !Number.isSafeInteger(openingAmount) || openingAmount < 0 || openingAmount > MAX_UGX) {
    return json({ error: "invalid_cash_session_input", requestId: context.requestId }, 400, context.requestId);
  }
  const key = idempotencyKey(request);
  if (!key) return json({ error: "idempotency_key_required", requestId: context.requestId }, 400, context.requestId);
  const body = { cashAccountId: accountId, branchId: context.scopedBranchId, openingAmount, reason };
  const fingerprint = await sha256(JSON.stringify(body));
  const replay = await replayOrConflict(env.DB, context.companyId, "CASH_SESSION_OPEN", key, fingerprint, context.requestId);
  if (replay.response) return replay.response;

  const account = await env.DB.prepare(
    "SELECT id,branch_id,ledger_account_id,account_type,work_area,display_name,status FROM cash_accounts WHERE company_id=?1 AND id=?2 LIMIT 1"
  ).bind(context.companyId, accountId).first();
  if (!account || account.status !== "ACTIVE" || account.branch_id !== context.scopedBranchId
    || account.account_type !== "CASH_DRAWER" || !["RETAIL", "MOBILE_MONEY"].includes(account.work_area)) {
    return json({ error: "active_work_area_cash_drawer_required", requestId: context.requestId }, 409, context.requestId);
  }
  const allowedRoles = account.work_area === "RETAIL"
    ? ["OWNER", "ADMIN", "MANAGER", "CASHIER"]
    : ["OWNER", "ADMIN", "MANAGER", "AGENT"];
  const access = await requireWorkArea(request, membership, context, account.work_area, allowedRoles);
  if (access.response) return access.response;
  const unresolved = await env.DB.prepare(
    "SELECT id,status FROM cash_sessions WHERE company_id=?1 AND cash_account_id=?2 AND status IN ('OPEN','SUBMITTED','DISPUTED') LIMIT 1"
  ).bind(context.companyId, accountId).first();
  if (unresolved) return json({ error: "cash_drawer_has_unresolved_session", requestId: context.requestId }, 409, context.requestId);

  const sessionId = crypto.randomUUID();
  const resultBody = {
    data: {
      id: sessionId, branchId: context.scopedBranchId, cashAccountId: accountId,
      cashAccountName: account.display_name, openingAmount, expectedClosingAmount: openingAmount,
      currency: "UGX", workArea: account.work_area, status: "OPEN", openedBy: identity.userId,
    },
  };
  try {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO cash_sessions (id,company_id,branch_id,cash_account_id,opened_by,opening_amount,expected_closing_amount,status) VALUES (?1,?2,?3,?4,?5,?6,?6,'OPEN')"
      ).bind(sessionId, context.companyId, context.scopedBranchId, accountId, identity.userId, openingAmount),
      auditStatement(env.DB, {
        companyId: context.companyId, actorId: identity.userId, action: "CASH_SESSION_OPENED",
        entityType: "CASH_SESSION", entityId: sessionId, reason, requestId: context.requestId,
        before: null, after: resultBody.data,
      }),
      idempotencyStatement(env.DB, {
        companyId: context.companyId, scope: "CASH_SESSION_OPEN", key, fingerprint,
        status: 201, body: resultBody, resourceType: "CASH_SESSION", resourceId: sessionId,
      }),
    ]);
    return json(resultBody, 201, context.requestId);
  } catch (error) {
    const existing = await replayOrConflict(env.DB, context.companyId, "CASH_SESSION_OPEN", key, fingerprint, context.requestId);
    if (existing.response) return existing.response;
    const message = String(error?.message || "");
    if (message.includes("UNIQUE constraint failed")) {
      return json({ error: "cash_drawer_has_unresolved_session", requestId: context.requestId }, 409, context.requestId);
    }
    console.error("[opoint] cash session open failed", { type: error?.name || "Error" });
    return json({ error: "cash_session_open_failed", requestId: context.requestId }, 500, context.requestId);
  }
}

async function submitCashSession(request, env, identity, membership, context, sessionId) {
  const parsed = await readJson(request, 4096);
  if (parsed.error) return json({ error: parsed.error, requestId: context.requestId }, parsed.status, context.requestId);
  const countedAmount = parsed.value.countedClosingAmount;
  const reason = clean(parsed.value.reason, 240) || "Cash count submitted";
  if (!Number.isSafeInteger(countedAmount) || countedAmount < 0 || countedAmount > MAX_UGX) {
    return json({ error: "cash_amounts_must_be_whole_ugx", requestId: context.requestId }, 400, context.requestId);
  }
  const key = idempotencyKey(request);
  if (!key) return json({ error: "idempotency_key_required", requestId: context.requestId }, 400, context.requestId);
  const fingerprint = await sha256(JSON.stringify({ sessionId, countedAmount, reason }));
  const replay = await replayOrConflict(env.DB, context.companyId, "CASH_SESSION_SUBMIT:" + sessionId, key, fingerprint, context.requestId);
  if (replay.response) return replay.response;

  const session = await env.DB.prepare(
    "SELECT cs.id,cs.branch_id,cs.cash_account_id,cs.opened_by,cs.expected_closing_amount,cs.status,ca.work_area FROM cash_sessions cs JOIN cash_accounts ca ON ca.company_id=cs.company_id AND ca.id=cs.cash_account_id WHERE cs.company_id=?1 AND cs.id=?2 LIMIT 1"
  ).bind(context.companyId, sessionId).first();
  if (!session || session.branch_id !== context.scopedBranchId) return json({ error: "cash_session_not_found", requestId: context.requestId }, 404, context.requestId);
  const allowedRoles = session.work_area === "MOBILE_MONEY"
    ? ["OWNER", "ADMIN", "MANAGER", "AGENT"]
    : ["OWNER", "ADMIN", "MANAGER", "CASHIER"];
  const access = await requireWorkArea(request, membership, context, session.work_area, allowedRoles);
  if (access.response) return access.response;
  if (session.opened_by !== identity.userId && !context.privileged) return json({ error: "cash_session_operator_mismatch", requestId: context.requestId }, 403, context.requestId);
  if (session.status !== "OPEN") return json({ error: "cash_session_not_open", requestId: context.requestId }, 409, context.requestId);
  if (session.expected_closing_amount == null) return json({ error: "cash_session_expected_balance_missing", requestId: context.requestId }, 409, context.requestId);
  const expected = Number(session.expected_closing_amount);
  const diff = calculateCashDifference(expected, countedAmount);
  if (!diff.ok) return json({ error: diff.error, requestId: context.requestId }, 400, context.requestId);
  const resultBody = {
    data: {
      id: sessionId, status: "SUBMITTED", expectedClosingAmount: Number(session.expected_closing_amount),
      countedClosingAmount: countedAmount, differenceAmount: diff.difference, submittedBy: identity.userId,
    },
  };
  try {
    await env.DB.batch([
      guardedCashSubmissionStatement(env.DB, {
        companyId: context.companyId, branchId: context.scopedBranchId, sessionId,
        expected, key, fingerprint, body: resultBody,
      }),
      env.DB.prepare(
        "UPDATE cash_sessions SET status='SUBMITTED',counted_closing_amount=?1,difference_amount=?2,closed_by=?3 WHERE company_id=?4 AND id=?5 AND status='OPEN'"
      ).bind(countedAmount, diff.difference, identity.userId, context.companyId, sessionId),
      auditStatement(env.DB, {
        companyId: context.companyId, actorId: identity.userId, action: "CASH_SESSION_SUBMITTED",
        entityType: "CASH_SESSION", entityId: sessionId, reason, requestId: context.requestId,
        before: session, after: resultBody.data,
      }),
    ]);
    return json(resultBody, 200, context.requestId);
  } catch {
    const existing = await replayOrConflict(env.DB, context.companyId, "CASH_SESSION_SUBMIT:" + sessionId, key, fingerprint, context.requestId);
    if (existing.response) return existing.response;
    return json({ error: "cash_session_submit_conflict", requestId: context.requestId }, 409, context.requestId);
  }
}

async function reviewCashSession(request, env, identity, membership, context, sessionId) {
  if (!["OWNER", "ADMIN", "MANAGER"].includes(membership.role_key)) {
    return json({ error: "cash_session_review_forbidden", requestId: context.requestId }, 403, context.requestId);
  }
  const parsed = await readJson(request, 4096);
  if (parsed.error) return json({ error: parsed.error, requestId: context.requestId }, parsed.status, context.requestId);
  const action = clean(parsed.value.action, 24).toLowerCase();
  const reason = clean(parsed.value.reason, 240);
  if (!["approve", "dispute", "resolve"].includes(action)) {
    return json({ error: "invalid_cash_session_review_action", requestId: context.requestId }, 400, context.requestId);
  }
  if (reason.length < 4) return json({ error: "review_reason_required", requestId: context.requestId }, 400, context.requestId);
  if (action === "resolve" && !context.privileged) {
    return json({ error: "owner_or_admin_required_to_resolve_dispute", requestId: context.requestId }, 403, context.requestId);
  }
  const key = idempotencyKey(request);
  if (!key) return json({ error: "idempotency_key_required", requestId: context.requestId }, 400, context.requestId);
  const fingerprint = await sha256(JSON.stringify({ sessionId, action, reason }));
  const scope = "CASH_SESSION_REVIEW:" + sessionId;
  const replay = await replayOrConflict(env.DB, context.companyId, scope, key, fingerprint, context.requestId);
  if (replay.response) return replay.response;

  const session = await env.DB.prepare(
    "SELECT cs.id,cs.branch_id,cs.cash_account_id,cs.opened_by,cs.expected_closing_amount,cs.counted_closing_amount,cs.difference_amount,cs.status,ca.work_area FROM cash_sessions cs JOIN cash_accounts ca ON ca.company_id=cs.company_id AND ca.id=cs.cash_account_id WHERE cs.company_id=?1 AND cs.id=?2 LIMIT 1"
  ).bind(context.companyId, sessionId).first();
  if (!session || session.branch_id !== context.scopedBranchId) return json({ error: "cash_session_not_found", requestId: context.requestId }, 404, context.requestId);
  const access = await requireWorkArea(request, membership, context, session.work_area, ["OWNER", "ADMIN", "MANAGER"], ["SUPERVISOR", "APPROVER"]);
  if (access.response) return access.response;
  let nextStatus;
  if (action === "approve" && session.status === "SUBMITTED") {
    if (Number(session.difference_amount) !== 0) return json({ error: "cash_difference_requires_dispute", requestId: context.requestId }, 409, context.requestId);
    nextStatus = "CLOSED";
  } else if (action === "dispute" && session.status === "SUBMITTED") {
    nextStatus = "DISPUTED";
  } else if (action === "resolve" && session.status === "DISPUTED") {
    nextStatus = "CLOSED";
  } else {
    return json({ error: "cash_session_review_transition_invalid", requestId: context.requestId }, 409, context.requestId);
  }
  const resultBody = {
    data: {
      id: sessionId, status: nextStatus, expectedClosingAmount: Number(session.expected_closing_amount),
      countedClosingAmount: Number(session.counted_closing_amount), differenceAmount: Number(session.difference_amount),
    },
  };
  const update = nextStatus === "CLOSED"
    ? env.DB.prepare(
      "UPDATE cash_sessions SET status='CLOSED',closed_by=?1,closed_at=CURRENT_TIMESTAMP WHERE company_id=?2 AND id=?3 AND status=?4"
    ).bind(identity.userId, context.companyId, sessionId, session.status)
    : env.DB.prepare(
      "UPDATE cash_sessions SET status='DISPUTED' WHERE company_id=?1 AND id=?2 AND status='SUBMITTED'"
    ).bind(context.companyId, sessionId);
  try {
    await env.DB.batch([
      update,
      auditStatement(env.DB, {
        companyId: context.companyId, actorId: identity.userId, action: "CASH_SESSION_" + nextStatus,
        entityType: "CASH_SESSION", entityId: sessionId, reason, requestId: context.requestId,
        before: session, after: resultBody.data,
      }),
      idempotencyStatement(env.DB, {
        companyId: context.companyId, scope, key, fingerprint, status: 200,
        body: resultBody, resourceType: "CASH_SESSION", resourceId: sessionId,
      }),
    ]);
    return json(resultBody, 200, context.requestId);
  } catch {
    const existing = await replayOrConflict(env.DB, context.companyId, scope, key, fingerprint, context.requestId);
    if (existing.response) return existing.response;
    return json({ error: "cash_session_review_conflict", requestId: context.requestId }, 409, context.requestId);
  }
}

async function recordOpeningStock(request, env, identity, membership, context) {
  const access = await requireWorkArea(request, membership, context, "RETAIL", ["OWNER", "ADMIN", "MANAGER"], ["SUPERVISOR", "APPROVER"]);
  if (access.response) return access.response;
  const parsed = await readJson(request, 4096);
  if (parsed.error) return json({ error: parsed.error, requestId: context.requestId }, parsed.status, context.requestId);
  const productId = clean(parsed.value.productId, 80);
  const quantity = parsed.value.quantity;
  const reason = clean(parsed.value.reason, 240);
  if (!productId || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100_000 || reason.length < 4) {
    return json({ error: "invalid_opening_stock_input", requestId: context.requestId }, 400, context.requestId);
  }
  const key = idempotencyKey(request);
  if (!key) return json({ error: "idempotency_key_required", requestId: context.requestId }, 400, context.requestId);
  const fingerprint = await sha256(JSON.stringify({ productId, quantity, branchId: context.scopedBranchId, reason }));
  const replay = await replayOrConflict(env.DB, context.companyId, "OPENING_STOCK", key, fingerprint, context.requestId);
  if (replay.response) return replay.response;

  const product = await env.DB.prepare(
    "SELECT id,sku,name,cost_amount,track_stock,status FROM products WHERE company_id=?1 AND id=?2 LIMIT 1"
  ).bind(context.companyId, productId).first();
  if (!product || product.status !== "ACTIVE" || Number(product.track_stock) !== 1) {
    return json({ error: "active_stock_tracked_product_required", requestId: context.requestId }, 409, context.requestId);
  }
  const unitCost = Number(product.cost_amount);
  const stockValue = quantity * unitCost;
  if (!Number.isSafeInteger(unitCost) || unitCost <= 0 || !Number.isSafeInteger(stockValue) || stockValue <= 0 || stockValue > MAX_UGX) {
    return json({ error: "positive_inventory_cost_required", requestId: context.requestId }, 400, context.requestId);
  }
  const location = await env.DB.prepare(
    "SELECT l.id FROM inventory_locations l JOIN branches b ON b.company_id=l.company_id AND b.id=l.branch_id WHERE l.company_id=?1 AND l.branch_id=?2 AND l.code IN ('MAIN','BR-'||b.branch_code||'-MAIN') AND l.status='ACTIVE' AND b.status='ACTIVE' ORDER BY CASE WHEN l.code='MAIN' THEN 0 ELSE 1 END LIMIT 1"
  ).bind(context.companyId, context.scopedBranchId).first();
  if (!location) return json({ error: "active_inventory_location_required", requestId: context.requestId }, 409, context.requestId);
  const history = await env.DB.prepare(
    "SELECT COUNT(*) AS movement_count,COALESCE(SUM(quantity_delta),0) AS quantity_on_hand FROM stock_movements WHERE company_id=?1 AND product_id=?2 AND location_id=?3"
  ).bind(context.companyId, productId, location.id).first();
  if (Number(history?.movement_count || 0) > 0 || Number(history?.quantity_on_hand || 0) !== 0) {
    return json({ error: "opening_stock_already_recorded", requestId: context.requestId }, 409, context.requestId);
  }
  const accounts = await env.DB.prepare(
    "SELECT id,account_code FROM ledger_accounts WHERE company_id=?1 AND status='ACTIVE' AND account_code IN ('1200','3000')"
  ).bind(context.companyId).all();
  const chart = new Map((accounts.results || []).map(row => [row.account_code, row.id]));
  if (!chart.has("1200") || !chart.has("3000")) {
    return json({ error: "inventory_opening_ledger_accounts_missing", requestId: context.requestId }, 409, context.requestId);
  }
  const journalLines = validateJournalLines([
    { ledgerAccountId: chart.get("1200"), debitAmount: stockValue, creditAmount: 0, memo: "Opening inventory" },
    { ledgerAccountId: chart.get("3000"), debitAmount: 0, creditAmount: stockValue, memo: "Owner-funded opening stock" },
  ]);
  if (!journalLines.ok) return json({ error: journalLines.error, requestId: context.requestId }, 400, context.requestId);

  const movementId = crypto.randomUUID();
  const journalId = crypto.randomUUID();
  const journalNumber = "JRN-" + journalId.slice(0, 12).toUpperCase();
  const resultBody = {
    data: {
      movementId, productId, sku: product.sku, productName: product.name,
      branchId: context.scopedBranchId, quantity, quantityOnHand: quantity,
      unitCostUGX: unitCost, stockValueUGX: stockValue, currency: "UGX",
      journalEntryId: journalId, status: "RECORDED",
    },
  };
  try {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO stock_movements (id,company_id,product_id,location_id,movement_type,quantity_delta,quantity_after,unit_cost_amount,reference_type,reference_id,idempotency_key,actor_id,reason) VALUES (?1,?2,?3,?4,'OPENING',?5,?5,?6,'OPENING_STOCK',?1,?7,?8,?9)"
      ).bind(movementId, context.companyId, productId, location.id, quantity, unitCost, "OPENING:" + await sha256(key + "|" + productId), identity.userId, reason),
      env.DB.prepare(
        "INSERT INTO journal_entries (id,company_id,branch_id,entry_number,source_type,source_id,status,currency,description,idempotency_key,created_by) VALUES (?1,?2,?3,?4,'OPENING_STOCK',?5,'DRAFT','UGX',?6,?7,?8)"
      ).bind(journalId, context.companyId, context.scopedBranchId, journalNumber, movementId, "Opening stock: " + product.name, key + ":OPENING_JOURNAL", identity.userId),
      ...journalLines.value.lines.map((line, index) => env.DB.prepare(
        "INSERT INTO journal_lines (id,company_id,journal_entry_id,line_number,ledger_account_id,debit_amount,credit_amount,memo) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)"
      ).bind(crypto.randomUUID(), context.companyId, journalId, index + 1, line.ledgerAccountId, line.debitAmount, line.creditAmount, line.memo)),
      env.DB.prepare(
        "UPDATE journal_entries SET status='POSTED',posted_by=?1,posted_at=CURRENT_TIMESTAMP WHERE company_id=?2 AND id=?3 AND status='DRAFT'"
      ).bind(identity.userId, context.companyId, journalId),
      auditStatement(env.DB, {
        companyId: context.companyId, actorId: identity.userId, action: "OPENING_STOCK_RECORDED",
        entityType: "STOCK_MOVEMENT", entityId: movementId, reason, requestId: context.requestId,
        before: null, after: resultBody.data,
      }),
      idempotencyStatement(env.DB, {
        companyId: context.companyId, scope: "OPENING_STOCK", key, fingerprint, status: 201,
        body: resultBody, resourceType: "STOCK_MOVEMENT", resourceId: movementId,
      }),
    ]);
    return json(resultBody, 201, context.requestId);
  } catch (error) {
    const existing = await replayOrConflict(env.DB, context.companyId, "OPENING_STOCK", key, fingerprint, context.requestId);
    if (existing.response) return existing.response;
    const message = String(error?.message || "");
    if (message.includes("UNIQUE constraint failed") || message.includes("stock_quantity_after_mismatch")) {
      return json({ error: "opening_stock_conflict_retry", requestId: context.requestId }, 409, context.requestId);
    }
    console.error("[opoint] opening stock record failed", { type: error?.name || "Error" });
    return json({ error: "opening_stock_record_failed", requestId: context.requestId }, 500, context.requestId);
  }
}

async function createCashSale(request, env, identity, membership, context) {
  const access = await requireWorkArea(request, membership, context, "RETAIL", ["OWNER", "ADMIN", "MANAGER", "CASHIER"]);
  if (access.response) return access.response;
  const parsed = await readJson(request, 12_000);
  if (parsed.error) return json({ error: parsed.error, requestId: context.requestId }, parsed.status, context.requestId);
  const normalized = validateRetailSaleRequest(parsed.value);
  if (normalized.error) return json({ error: normalized.error, requestId: context.requestId }, normalized.status, context.requestId);
  const key = idempotencyKey(request);
  if (!key) return json({ error: "idempotency_key_required", requestId: context.requestId }, 400, context.requestId);
  const saleInput = {
    cashSessionId: normalized.value.cashSessionId,
    items: normalized.value.items,
    customerId: normalized.value.customerId,
    branchId: context.scopedBranchId,
    paymentMethod: "CASH",
    ...(normalized.value.tenderedAmount === undefined ? {} : {tenderedAmount:normalized.value.tenderedAmount}),
  };
  const routing = await prepareReceiptRouting(env, normalized.value.customerPhone);
  const fingerprint = await sha256(JSON.stringify({...saleInput, ...(routing.fingerprint ? {receiptRouting:routing.fingerprint} : {})}));

  const session = await env.DB.prepare(
    "SELECT cs.id,cs.branch_id,cs.opened_by,cs.expected_closing_amount,cs.status,ca.id AS cash_account_id,ca.ledger_account_id,ca.work_area,ca.account_type FROM cash_sessions cs JOIN cash_accounts ca ON ca.company_id=cs.company_id AND ca.id=cs.cash_account_id WHERE cs.company_id=?1 AND cs.id=?2 LIMIT 1"
  ).bind(context.companyId, saleInput.cashSessionId).first();
  if (!session || session.branch_id !== context.scopedBranchId) return json({ error: "cash_session_not_found", requestId: context.requestId }, 404, context.requestId);
  // Replayed receipts are still protected by current session ownership.
  // Closed sessions may replay original receipts, but never post a new sale.
  if (session.opened_by !== identity.userId && !context.privileged) {
    return json({ error: "cash_session_operator_mismatch", requestId: context.requestId }, 403, context.requestId);
  }
  const replay = await replayOrConflict(env.DB, context.companyId, "RETAIL_CASH_SALE", key, fingerprint, context.requestId);
  if (replay.response) return replay.response;
  if (session.status !== "OPEN" || session.work_area !== "RETAIL" || session.account_type !== "CASH_DRAWER") {
    return json({ error: "open_retail_cash_session_required", requestId: context.requestId }, 409, context.requestId);
  }

  let customerName = null;
  if (saleInput.customerId) {
    const customer = await env.DB.prepare(
      "SELECT id,display_name FROM customers WHERE company_id=?1 AND id=?2 AND status='ACTIVE' LIMIT 1"
    ).bind(context.companyId, saleInput.customerId).first();
    if (!customer) return json({ error: "active_customer_required", requestId: context.requestId }, 404, context.requestId);
    customerName = customer.display_name;
  }

  const productIds = saleInput.items.map(item => item.productId);
  const placeholders = productIds.map((_, index) => "?"+(index+2)).join(",");
  const productResult = await env.DB.prepare(
    "SELECT p.id,p.sku,p.name,p.cost_amount,p.selling_amount,p.track_stock,p.status,EXISTS(SELECT 1 FROM retail_serial_units u WHERE u.company_id=p.company_id AND u.product_id=p.id) AS serial_required FROM products p WHERE p.company_id=?1 AND p.id IN ("+placeholders+")"
  ).bind(context.companyId, ...productIds).all();
  const products = productResult.results || [];
  const productMap = new Map(products.map(product => [product.id, product]));
  if (productMap.size !== productIds.length || products.some(product => product.status !== "ACTIVE")) {
    return json({ error: "active_products_required", requestId: context.requestId }, 409, context.requestId);
  }

  const selectedSerials=saleInput.items.flatMap(item=>(item.serials||[]).map(serial=>({productId:item.productId,serial})));
  for(const item of saleInput.items) {
    if((productMap.get(item.productId).serial_required===1)!==Boolean(item.serials))
      return json({error:"serial_tracking_selection_required",requestId:context.requestId},409,context.requestId);
  }
  if(selectedSerials.length) {
    const available=await env.DB.prepare("SELECT u.product_id,u.serial FROM retail_serial_units u WHERE u.company_id=?1 AND u.branch_id=?2 AND u.serial IN ("+selectedSerials.map((_,i)=>"?"+(i+3)).join(",")+") AND NOT EXISTS(SELECT 1 FROM retail_serial_allocations a WHERE a.company_id=u.company_id AND a.unit_id=u.id)").bind(context.companyId,context.scopedBranchId,...selectedSerials.map(x=>x.serial)).all();
    const map=new Map((available.results||[]).map(x=>[x.serial,x.product_id]));
    if(selectedSerials.some(x=>map.get(x.serial)!==x.productId)) return json({error:"serial_not_available_for_product",requestId:context.requestId},409,context.requestId);
  }

  const location = await env.DB.prepare(
    "SELECT l.id FROM inventory_locations l JOIN branches b ON b.company_id=l.company_id AND b.id=l.branch_id WHERE l.company_id=?1 AND l.branch_id=?2 AND l.code IN ('MAIN','BR-'||b.branch_code||'-MAIN') AND l.status='ACTIVE' AND b.status='ACTIVE' ORDER BY CASE WHEN l.code='MAIN' THEN 0 ELSE 1 END LIMIT 1"
  ).bind(context.companyId, context.scopedBranchId).first();
  if (!location) return json({ error: "active_inventory_location_required", requestId: context.requestId }, 409, context.requestId);

  const stockResult = await env.DB.prepare(
    "SELECT product_id,COALESCE(SUM(quantity_delta),0) AS quantity_on_hand FROM stock_movements WHERE company_id=?1 AND location_id=?2 AND product_id IN ("+productIds.map((_,index)=>"?"+(index+3)).join(",")+") GROUP BY product_id"
  ).bind(context.companyId, location.id, ...productIds).all();
  const onHand = new Map((stockResult.results || []).map(row => [row.product_id, Number(row.quantity_on_hand)]));
  for (const item of saleInput.items) {
    const product = productMap.get(item.productId);
    const available = onHand.get(item.productId) || 0;
    if (Number(product.track_stock) === 1 && available < item.quantity) {
      return json({ error: "insufficient_stock", productId: item.productId, available, requested: item.quantity, requestId: context.requestId }, 409, context.requestId);
    }
  }

  const amounts = calculateSaleAmounts(saleInput.items.map(item => {
    const product = productMap.get(item.productId);
    return {
      productId: item.productId,
      quantity: item.quantity,
      unitPriceAmount: Number(product.selling_amount),
      unitCostAmount: Number(product.track_stock) === 1 ? Number(product.cost_amount) : 0,
      discountAmount: 0,
    };
  }), 0);
  if (!amounts.ok || amounts.value.totalAmount <= 0) {
    return json({ error: amounts.error || "sale_total_must_be_positive", requestId: context.requestId }, 400, context.requestId);
  }

  if (saleInput.tenderedAmount !== undefined && saleInput.tenderedAmount < amounts.value.totalAmount)
    return json({error:"insufficient_cash_tender",requestId:context.requestId},409,context.requestId);
  const receiptContext = await env.DB.prepare(`
    SELECT b.name AS branch_name,b.address AS branch_address,b.public_phone,
      sm.display_name AS staff_name,ep.employee_number,
      lp.registered_name,lp.registration_reference,lp.registered_office,lp.incorporation_status,
      CASE WHEN d.id IS NOT NULL THEN 1 ELSE 0 END AS incorporation_verified,
      CASE WHEN d.id IS NOT NULL AND d.reference_hint=lp.registration_reference THEN 1 ELSE 0 END AS registration_reference_verified
    FROM branches b JOIN staff_memberships sm ON sm.company_id=b.company_id
      AND sm.identity_subject=?3 AND sm.status='ACTIVE'
    LEFT JOIN employee_profiles ep ON ep.company_id=sm.company_id AND ep.staff_membership_id=sm.id
    LEFT JOIN company_legal_profiles lp ON lp.company_id=b.company_id
    LEFT JOIN governance_documents d ON d.id=lp.incorporation_document_id AND d.company_id=b.company_id
      AND d.document_type='CERTIFICATE_OF_INCORPORATION' AND d.verification_status='VERIFIED'
    WHERE b.company_id=?1 AND b.id=?2 AND b.status='ACTIVE' LIMIT 1`
  ).bind(context.companyId,context.scopedBranchId,identity.userId).first();
  if (!receiptContext) return json({error:"receipt_identity_unavailable",requestId:context.requestId},409,context.requestId);
  let receiptDetails;
  try {
    receiptDetails=receiptIdentity(receiptContext,customerName,Boolean(saleInput.customerId),
      amounts.value.totalAmount,saleInput.tenderedAmount);
  } catch {
    return json({error:"receipt_identity_unavailable",requestId:context.requestId},409,context.requestId);
  }

  const chartResult = await env.DB.prepare(
    "SELECT id,account_code FROM ledger_accounts WHERE company_id=?1 AND status='ACTIVE' AND account_code IN ('1200','4000','5000')"
  ).bind(context.companyId).all();
  const chart = new Map((chartResult.results || []).map(row => [row.account_code, row.id]));
  const cashLedger = await env.DB.prepare(
    "SELECT id FROM ledger_accounts WHERE company_id=?1 AND id=?2 AND status='ACTIVE' AND currency='UGX' LIMIT 1"
  ).bind(context.companyId, session.ledger_account_id).first();
  if (!cashLedger || !chart.has("4000") || (amounts.value.costAmount > 0 && (!chart.has("1200") || !chart.has("5000")))) {
    return json({ error: "required_active_ledger_accounts_missing", requestId: context.requestId }, 409, context.requestId);
  }

  const journalLines = [
    { ledgerAccountId: cashLedger.id, debitAmount: amounts.value.totalAmount, creditAmount: 0, memo: "Cash received" },
    { ledgerAccountId: chart.get("4000"), debitAmount: 0, creditAmount: amounts.value.totalAmount, memo: "Retail sales revenue" },
  ];
  if (amounts.value.costAmount > 0) {
    journalLines.push(
      { ledgerAccountId: chart.get("5000"), debitAmount: amounts.value.costAmount, creditAmount: 0, memo: "Cost of goods sold" },
      { ledgerAccountId: chart.get("1200"), debitAmount: 0, creditAmount: amounts.value.costAmount, memo: "Inventory relieved at cost" },
    );
  }
  const validJournal = validateJournalLines(journalLines);
  if (!validJournal.ok) return json({ error: validJournal.error, requestId: context.requestId }, 400, context.requestId);

  // Only an authorized, validated sale can ask Otya ID to resolve a consenting
  // account. Never disclose matched/unmatched status or reattribute on replay.
  const recipient = await resolveReceiptRecipient(request, env, identity, context, normalized.value.customerPhone, routing);
  const saleId = crypto.randomUUID();
  const paymentId = crypto.randomUUID();
  const journalId = crypto.randomUUID();
  const receiptDate = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10).replace(/-/g, "");
  const receiptNumber = "OTY-" + receiptDate + "-" + saleId.slice(0, 8).toUpperCase();
  const journalNumber = "JRN-" + journalId.slice(0, 12).toUpperCase();
  // A receipt is issued with the sale, never after a successful response.
  // The opaque verification hash is server-only; no public lookup is enabled.
  const receiptId = crypto.randomUUID();
  const verificationHash = await sha256(crypto.randomUUID() + ":" + crypto.randomUUID());
  const receiptSnapshot = JSON.stringify({
    version: 2, receiptNumber, currency: "UGX", paymentMethod: "CASH",
    identity:receiptDetails,
    subtotalAmount: amounts.value.subtotalAmount, discountAmount: 0, taxAmount: 0,
    totalAmount: amounts.value.totalAmount,
    items: amounts.value.lines.map(line => {
      const product = productMap.get(line.productId);
      return { sku: product.sku, name: product.name, quantity: line.quantity,
        unitPrice: line.unitPriceAmount, total: line.lineTotalAmount, ...(selectedSerials.some(x=>x.productId===line.productId)?{serials:selectedSerials.filter(x=>x.productId===line.productId).map(x=>x.serial).sort()}: {}) };
    }),
  });
  const resultBody = {
    data: {
      id: saleId, receiptNumber, status: "COMPLETED", currency: "UGX",
      subtotalAmount: amounts.value.subtotalAmount, discountAmount: 0, taxAmount: 0,
      totalAmount: amounts.value.totalAmount,
      cashSessionId: session.id, receiptStatus: "ISSUED",
    },
  };
  const statements = [
    env.DB.prepare(
      "INSERT INTO sales (id,company_id,branch_id,cash_session_id,receipt_number,customer_id,status,currency,subtotal_amount,discount_amount,tax_amount,total_amount,cost_amount,idempotency_key,actor_id,completed_at) VALUES (?1,?2,?3,?4,?5,?6,'COMPLETED','UGX',?7,0,0,?8,?9,?10,?11,CURRENT_TIMESTAMP)"
    ).bind(saleId, context.companyId, context.scopedBranchId, session.id, receiptNumber, saleInput.customerId, amounts.value.subtotalAmount, amounts.value.totalAmount, amounts.value.costAmount, key, identity.userId),
    ...amounts.value.lines.map(line => {
      const product = productMap.get(line.productId);
      return env.DB.prepare(
        "INSERT INTO sale_lines (id,company_id,sale_id,product_id,sku_snapshot,name_snapshot,quantity,unit_price_amount,unit_cost_amount,discount_amount,line_total_amount) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,0,?10)"
      ).bind(crypto.randomUUID(), context.companyId, saleId, line.productId, product.sku, product.name, line.quantity, line.unitPriceAmount, line.unitCostAmount, line.lineTotalAmount);
    }),
    ...(selectedSerials.length ? [env.DB.prepare(`INSERT INTO retail_serial_allocations(id,company_id,sale_id,unit_id)
      SELECT lower(hex(randomblob(16))),?1,?2,u.id FROM json_each(?3) x
      LEFT JOIN retail_serial_units u ON u.company_id=?1 AND u.branch_id=?4
        AND u.serial=json_extract(x.value,'$.serial') AND u.product_id=json_extract(x.value,'$.productId')`)
      .bind(context.companyId,saleId,JSON.stringify(selectedSerials),context.scopedBranchId)] : []),
    env.DB.prepare(
      "INSERT INTO payment_intents (id,company_id,branch_id,source_type,source_id,operation_type,provider_code,status,amount,fee_amount,commission_amount,currency,idempotency_key,actor_id,resolved_at) VALUES (?1,?2,?3,'SALE',?4,'COLLECTION','CASH','SUCCEEDED',?5,0,0,'UGX',?6,?7,CURRENT_TIMESTAMP)"
    ).bind(paymentId, context.companyId, context.scopedBranchId, saleId, amounts.value.totalAmount, key + ":PAYMENT", identity.userId),
    env.DB.prepare(
      "INSERT INTO sale_payments (id,company_id,sale_id,payment_intent_id,allocated_amount) VALUES (?1,?2,?3,?4,?5)"
    ).bind(crypto.randomUUID(), context.companyId, saleId, paymentId, amounts.value.totalAmount),
    env.DB.prepare(
      "INSERT INTO journal_entries (id,company_id,branch_id,entry_number,source_type,source_id,status,currency,description,idempotency_key,created_by) VALUES (?1,?2,?3,?4,'RETAIL_SALE',?5,'DRAFT','UGX',?6,?7,?8)"
    ).bind(journalId, context.companyId, context.scopedBranchId, journalNumber, saleId, "Cash retail sale " + receiptNumber, key + ":JOURNAL", identity.userId),
    ...validJournal.value.lines.map((line, index) => env.DB.prepare(
      "INSERT INTO journal_lines (id,company_id,journal_entry_id,line_number,ledger_account_id,debit_amount,credit_amount,memo) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)"
    ).bind(crypto.randomUUID(), context.companyId, journalId, index + 1, line.ledgerAccountId, line.debitAmount, line.creditAmount, line.memo)),
    env.DB.prepare(
      "UPDATE journal_entries SET status='POSTED',posted_by=?1,posted_at=CURRENT_TIMESTAMP WHERE company_id=?2 AND id=?3 AND status='DRAFT'"
    ).bind(identity.userId, context.companyId, journalId),
  ];

  for (const line of amounts.value.lines) {
    const product = productMap.get(line.productId);
    if (Number(product.track_stock) !== 1) continue;
    const current = onHand.get(line.productId) || 0;
    const after = current - line.quantity;
    statements.push(env.DB.prepare(
      "INSERT INTO stock_movements (id,company_id,product_id,location_id,movement_type,quantity_delta,quantity_after,unit_cost_amount,reference_type,reference_id,idempotency_key,actor_id,reason) VALUES (?1,?2,?3,?4,'SALE',?5,?6,?7,'SALE',?8,?9,?10,?11)"
    ).bind(
      crypto.randomUUID(), context.companyId, line.productId, location.id, -line.quantity, after,
      line.unitCostAmount, saleId, "SALE:" + await sha256(key + "|" + line.productId), identity.userId,
      "Retail cash sale " + receiptNumber,
    ));
  }

  statements.push(
    env.DB.prepare(
      "INSERT INTO issued_receipts (id,company_id,branch_id,receipt_number,receipt_kind,source_type,source_id,issue_status,currency,total_amount,receipt_snapshot_json,verification_token_hash,idempotency_key,issued_by) VALUES (?1,?2,?3,?4,'RETAIL_SALE','SALE',?5,'ISSUED','UGX',?6,?7,?8,?9,?10)"
    ).bind(receiptId, context.companyId, context.scopedBranchId, receiptNumber, saleId,
      amounts.value.totalAmount, receiptSnapshot, verificationHash, "RETAIL:" + await sha256(key), identity.userId),
    ...(recipient ? [receiptOwnerStatement(env.DB,{companyId:context.companyId,receiptId,subject:recipient,actorId:identity.userId})] : []),
    env.DB.prepare(
      "UPDATE cash_sessions SET expected_closing_amount=COALESCE(expected_closing_amount,opening_amount)+?1 WHERE company_id=?2 AND id=?3 AND status='OPEN'"
    ).bind(amounts.value.totalAmount, context.companyId, session.id),
    auditStatement(env.DB, {
      companyId: context.companyId, actorId: identity.userId, action: "RETAIL_CASH_SALE_POSTED",
      entityType: "SALE", entityId: saleId, reason: "Cash sale posted against open retail cash session",
      requestId: context.requestId, before: null, after: {...resultBody.data,...(normalized.value.customerPhone ? {digitalReceiptRequested:true} : {})},
    }),
    idempotencyStatement(env.DB, {
      companyId: context.companyId, scope: "RETAIL_CASH_SALE", key, fingerprint,
      status: 201, body: resultBody, resourceType: "SALE", resourceId: saleId,
    }),
  );

  try {
    await env.DB.batch(statements);
    return json(resultBody, 201, context.requestId);
  } catch (error) {
    const existing = await replayOrConflict(env.DB, context.companyId, "RETAIL_CASH_SALE", key, fingerprint, context.requestId);
    if (existing.response) return existing.response;
    const message = String(error?.message || "");
    if (message.includes("UNIQUE constraint failed") || message.includes("stock_quantity_after_mismatch")
      || message.includes("sale_requires_open_retail_cash_session") || message.includes("SERIAL_ALLOCATION")) {
      return json({ error: "sale_conflict_retry", requestId: context.requestId }, 409, context.requestId);
    }
    console.error("[opoint] cash sale failed", { type: error?.name || "Error" });
    return json({ error: "cash_sale_post_failed", requestId: context.requestId }, 500, context.requestId);
  }
}

// Staff-assisted quote: read-only server priced preview. It does not create
// an intent, reserve inventory, authorize a payment, or report success.
async function quoteRetailCollection(request, env, membership, context) {
  const access = await requireWorkArea(request, membership, context, "RETAIL", ["OWNER", "ADMIN", "MANAGER", "CASHIER"]);
  if (access.response) return access.response;
  const parsed = await readJson(request, 12000);
  if (parsed.error) return json({error:parsed.error,requestId:context.requestId},parsed.status,context.requestId);
  const normalized = normalizeRetailQuoteRequest(parsed.value);
  if (normalized.error) return json({error:normalized.error,requestId:context.requestId},normalized.status,context.requestId);
  const items = normalized.value;
  const productIds = items.map(item=>item.productId);
  const placeholders = productIds.map((_, index)=>"?"+(index+2)).join(",");
  const result = await env.DB.prepare(
    "SELECT p.id,p.sku,p.name,p.selling_amount,p.currency,p.track_stock,p.status,EXISTS(SELECT 1 FROM retail_serial_units u WHERE u.company_id=p.company_id AND u.product_id=p.id) AS serial_required,(SELECT COUNT(*) FROM retail_serial_units u WHERE u.company_id=p.company_id AND u.product_id=p.id AND u.branch_id=?"+(productIds.length+2)+" AND NOT EXISTS(SELECT 1 FROM retail_serial_allocations a WHERE a.company_id=u.company_id AND a.unit_id=u.id)) AS serial_available FROM products p WHERE p.company_id=?1 AND p.id IN ("+placeholders+")"
  ).bind(context.companyId,...productIds,context.scopedBranchId).all();
  const location = await env.DB.prepare(
    "SELECT l.id FROM inventory_locations l JOIN branches b ON b.company_id=l.company_id AND b.id=l.branch_id WHERE l.company_id=?1 AND l.branch_id=?2 AND l.code IN ('MAIN','BR-'||b.branch_code||'-MAIN') AND l.status='ACTIVE' AND b.status='ACTIVE' ORDER BY CASE WHEN l.code='MAIN' THEN 0 ELSE 1 END LIMIT 1"
  ).bind(context.companyId,context.scopedBranchId).first();
  if (!location) return json({error:"active_inventory_location_required",requestId:context.requestId},409,context.requestId);
  const stock = await env.DB.prepare(
    "SELECT product_id,COALESCE(SUM(quantity_delta),0) AS quantity_on_hand FROM stock_movements WHERE company_id=?1 AND location_id=?2 AND product_id IN ("+productIds.map((_,index)=>"?"+(index+3)).join(",")+") GROUP BY product_id"
  ).bind(context.companyId,location.id,...productIds).all();
  const quoted = createRetailQuote(items,(result.results || []).map(p=>({...p,track_stock:Number(p.track_stock)})),new Map((stock.results || []).map(row=>[row.product_id,Number(row.quantity_on_hand)])));
  if (quoted.error) return json({error:quoted.error,requestId:context.requestId},quoted.status,context.requestId);
  return json({data:quoted.value,requestId:context.requestId},200,context.requestId);
}

async function registerSerialUnit(request,env,identity,membership,context) {
  const access=await requireWorkArea(request,membership,context,"RETAIL",["OWNER","ADMIN","MANAGER"],["SUPERVISOR","APPROVER"]);
  if(access.response) return access.response;
  const parsed=await readJson(request,4096);
  if(parsed.error) return json({error:parsed.error,requestId:context.requestId},parsed.status,context.requestId);
  const input=parsed.value,serial=normalizeSerial(input.serial),productId=clean(input.productId,80);
  if(!serial||!productId||input.confirmSerialTracking!==true||Object.keys(input).some(k=>!["serial","productId","confirmSerialTracking"].includes(k)))
    return json({error:"invalid_serial_registration",requestId:context.requestId},400,context.requestId);
  const {companyId,scopedBranchId:branchId,requestId}=context;
  const find=async()=>env.DB.prepare("SELECT product_id,branch_id,actor_id FROM retail_serial_units WHERE company_id=?1 AND serial=?2").bind(companyId,serial).first();
  const prior=await find();
  if(prior) return prior.product_id===productId && prior.branch_id===branchId && prior.actor_id===identity.userId
    ? json({data:{productId,serial,registered:true},idempotentReplay:true,requestId},200,requestId)
    : json({error:"serial_already_registered",requestId},409,requestId);
  try {
    await env.DB.prepare("INSERT INTO retail_serial_units(id,company_id,branch_id,product_id,serial,actor_id) VALUES (?1,?2,?3,?4,?5,?6)")
      .bind(crypto.randomUUID(),companyId,branchId,productId,serial,identity.userId).run();
    return json({data:{productId,serial,registered:true},requestId},201,requestId);
  } catch(error) {
    const old=await find();
    if(old) return old.product_id===productId&&old.branch_id===branchId&&old.actor_id===identity.userId
      ? json({data:{productId,serial,registered:true},idempotentReplay:true,requestId},200,requestId)
      : json({error:"serial_already_registered",requestId},409,requestId);
    if(String(error?.message||"").includes("SERIAL_REQUIRES_AVAILABLE_STOCK")) return json({error:"serial_requires_available_stock",requestId},409,requestId);
    return json({error:"serial_registration_unavailable",requestId},503,requestId);
  }
}

// A physical handover is a separate staff acknowledgement, not a payment.
// Only full-basket quantity acknowledgement is enabled; no serial-unit proof.
export function normalizeHandoverRequest(body,partial=false) {
  if (!body || Object.keys(body).some(k=>!["receipt","items","confirmPhysicalHandover"].includes(k))
      || body.confirmPhysicalHandover!==true) return null;
  const receipt=normalizePurchaseReference(body.receipt);
  if (!receipt || !Array.isArray(body.items) || body.items.length<1 || body.items.length>40) return null;
  const seen=new Set();
  const items=[];
  for (const item of body.items) {
    if (!item || typeof item!=="object" || Array.isArray(item) ||
        Object.keys(item).some(k=>!(partial?["sku","quantity","serials"]:["sku","quantity"]).includes(k)) ||
        typeof item.sku!=="string" || !item.sku.trim() || item.sku.length>80 ||
        !Number.isSafeInteger(item.quantity) || item.quantity<1 || item.quantity>400000 || seen.has(item.sku)) return null;
    let serials;
    if(item.serials!==undefined) {
      if(!partial||!Array.isArray(item.serials)||item.serials.length!==item.quantity||item.serials.length>40)return null;
      serials=item.serials.map(normalizeSerial);
      if(serials.some(x=>!x)||new Set(serials).size!==serials.length)return null;
      serials.sort();
    }
    seen.add(item.sku); items.push({sku:item.sku,quantity:item.quantity,...(serials?{serials}:{})});
  }
  const serials=items.flatMap(x=>x.serials||[]);
  if(serials.length>40||new Set(serials).size!==serials.length)return null;
  items.sort((a,b)=>a.sku<b.sku?-1:a.sku>b.sku?1:0);
  return {receipt,items};
}

function exactHandoverItems(requested,sold) {
  const totals=new Map();
  for(const line of sold) totals.set(line.sku,(totals.get(line.sku)||0)+line.quantity);
  return requested.length===totals.size && requested.every(line=>totals.get(line.sku)===line.quantity);
}

async function recordRetailHandover(request,env,identity,membership,context,partial=false) {
  const table=partial?"retail_pickup_events":"retail_handover_events";
  const kind=partial?"STAFF_PICKUP_ACKNOWLEDGEMENT":"STAFF_QUANTITY_ACKNOWLEDGEMENT";
  const access=await requireWorkArea(request,membership,context,"RETAIL",["OWNER","ADMIN","MANAGER","CASHIER"]);
  if(access.response) return access.response;
  const {companyId,scopedBranchId:branchId,requestId}=context;
  const key=idempotencyKey(request);
  if(!key) return json({error:"idempotency_key_required",requestId},400,requestId);
  const parsed=await readJson(request,8192);
  if(parsed.error) return json({error:parsed.error,requestId},parsed.status,requestId);
  const input=normalizeHandoverRequest(parsed.value,partial);
  if(!input) return json({error:"invalid_handover_request",requestId},400,requestId);
  const fingerprint=await sha256(JSON.stringify(input));
  const prior=async()=>env.DB.prepare(`SELECT actor_id,request_fingerprint,recorded_at FROM ${table} WHERE company_id=?1 AND branch_id=?2 AND idempotency_key=?3`).bind(companyId,branchId,key).first();
  const replay=old=>old.actor_id===identity.userId && old.request_fingerprint===fingerprint
    ? json({data:{receiptNumber:input.receipt,handoverRecordedAt:old.recorded_at,kind},idempotentReplay:true,requestId},200,requestId)
    : json({error:"idempotency_key_payload_conflict",requestId},409,requestId);
  const old=await prior();
  if(old) return replay(old);
  const row=await env.DB.prepare(PURCHASE_LOOKUP_SQL).bind(companyId,branchId,input.receipt).first();
  if(!row) return json({error:"purchase_not_found",requestId},404,requestId);
  if(row.handover_recorded_at) return json({error:"handover_already_recorded",requestId},409,requestId);
  const purchase=projectPurchaseLookup(row);
  if(!purchase.cashReceiptPrintable || (partial && !["NOT_RECORDED","PARTIAL"].includes(purchase.pickupStatus)) || (!partial && !exactHandoverItems(input.items,purchase.items)))
    return json({error:"handover_requires_matching_cash_purchase_and_full_quantities",requestId},409,requestId);
  // Recheck the same authoritative sale evidence inside the single INSERT.
  // A simultaneous reversal, edited sale line or competing handover fails closed.
  try {
    const inserted=await env.DB.prepare(`
      INSERT INTO ${table} (id,company_id,branch_id,sale_id,actor_id,idempotency_key,request_fingerprint,items_json)
      SELECT ?4,?1,?2,v.sale_id,?5,?6,?7,?8 FROM (${PURCHASE_LOOKUP_SQL}) v
      WHERE v.status='COMPLETED' AND v.completed_at IS NOT NULL AND v.handover_recorded_at IS NULL
        AND v.receipt_matches=1 AND v.receipt_status='ISSUED' AND v.journal_posted=1 AND v.cash_journal_matches=1
        AND v.receipt_snapshot=?9 AND v.lines=?10 AND v.payments=?11
        AND v.total_amount=?12 AND v.subtotal_amount=?13 AND v.discount_amount=?14 AND v.tax_amount=?15
        AND v.customer_linked=?16 AND v.currency='UGX'
        AND EXISTS (SELECT 1 FROM branches WHERE company_id=?1 AND id=?2 AND status='ACTIVE')
        AND EXISTS (SELECT 1 FROM companies WHERE id=?1 AND status='ACTIVE')
        AND EXISTS (SELECT 1 FROM staff_memberships sm
          WHERE sm.company_id=?1 AND sm.identity_subject=?5 AND sm.status='ACTIVE'
            AND (sm.role_key IN ('OWNER','ADMIN') OR
              (sm.role_key IN ('MANAGER','CASHIER') AND (sm.branch_id IS NULL OR sm.branch_id=?2)
                AND EXISTS (SELECT 1 FROM staff_work_assignments a WHERE a.company_id=?1 AND a.staff_membership_id=sm.id
                  AND a.branch_id=?2 AND a.work_area='RETAIL' AND a.status='ACTIVE'
                  AND a.duty_role IN ('OPERATOR','SUPERVISOR','APPROVER')))))
    `).bind(companyId,branchId,input.receipt,crypto.randomUUID(),identity.userId,key,fingerprint,JSON.stringify(input.items),
      row.receipt_snapshot,row.lines,row.payments,row.total_amount,row.subtotal_amount,row.discount_amount,row.tax_amount,row.customer_linked).run();
    if(inserted.meta?.changes!==1) {
      const raced=await prior();
      return raced ? replay(raced) : json({error:"handover_record_changed_review",requestId},409,requestId);
    }
    const stored=await prior();
    if(!stored) return json({error:"handover_confirmation_unavailable_retry_same_key",requestId},503,requestId);
    return json({data:{receiptNumber:input.receipt,handoverRecordedAt:stored.recorded_at,kind},requestId},201,requestId);
  } catch(error) {
    const raced=await prior();
    if(raced) return replay(raced);
    if(/UNIQUE constraint failed|PICKUP_|HANDOVER_/.test(String(error?.message||""))) return json({error:"pickup_quantity_or_serial_conflict",requestId},409,requestId);
    console.error("[opoint] handover recording failed",{type:error?.name||"Error"});
    return json({error:"handover_confirmation_unavailable_retry_same_key",requestId},503,requestId);
  }
}

export function normalizeTransferRequest(body) {
  if(!body||Object.keys(body).some(k=>!["sourceLocationId","destinationLocationId","productId","quantity","reason","confirmPhysicalTransfer"].includes(k))||body.confirmPhysicalTransfer!==true)return null;
  const source=exactId(body.sourceLocationId),destination=exactId(body.destinationLocationId),product=exactId(body.productId),reason=clean(body.reason,240);
  if(!source||!destination||source===destination||!product||!Number.isSafeInteger(body.quantity)||body.quantity<1||body.quantity>100000||reason.length<4)return null;
  return {sourceLocationId:source,destinationLocationId:destination,productId:product,quantity:body.quantity,reason};
}
async function recordStockTransfer(request,env,identity,membership,context) {
  const access=await requireWorkArea(request,membership,context,"RETAIL",["OWNER","ADMIN"]);
  if(access.response)return access.response;
  const parsed=await readJson(request,4096);
  if(parsed.error)return json({error:parsed.error,requestId:context.requestId},parsed.status,context.requestId);
  const input=normalizeTransferRequest(parsed.value),key=idempotencyKey(request);
  const {companyId,scopedBranchId:branchId,requestId}=context;
  if(!input||!key)return json({error:"invalid_transfer_request",requestId},400,requestId);
  const fingerprint=await sha256(JSON.stringify({...input,branchId,actorId:identity.userId}));
  const prior=await replayOrConflict(env.DB,companyId,"RETAIL_STOCK_TRANSFER",key,fingerprint,requestId);
  if(prior.response)return prior.response;
  const locations=await env.DB.prepare("SELECT l.id,l.branch_id FROM inventory_locations l JOIN branches b ON b.company_id=l.company_id AND b.id=l.branch_id WHERE l.company_id=?1 AND l.id IN (?2,?3) AND l.status='ACTIVE' AND b.status='ACTIVE'").bind(companyId,input.sourceLocationId,input.destinationLocationId).all();
  const map=new Map((locations.results||[]).map(l=>[l.id,l.branch_id]));
  if(map.get(input.sourceLocationId)!==branchId||!map.has(input.destinationLocationId))return json({error:"transfer_location_scope_invalid",requestId},409,requestId);
  const id=crypto.randomUUID(),destinationBranchId=map.get(input.destinationLocationId);
  const resultBody={data:{transferId:id,sourceBranchId:branchId,destinationBranchId,productId:input.productId,quantity:input.quantity,status:"CONFIRMED_PHYSICAL_TRANSFER"}};
  const movement=async(location,type,delta)=>env.DB.prepare(`INSERT INTO stock_movements(id,company_id,product_id,location_id,movement_type,quantity_delta,quantity_after,reference_type,reference_id,idempotency_key,actor_id,reason)
    VALUES (?1,?2,?3,?4,?5,?6,COALESCE((SELECT SUM(quantity_delta) FROM stock_movements WHERE company_id=?2 AND product_id=?3 AND location_id=?4),0)+?6,'RETAIL_TRANSFER',?7,?8,?9,?10)`)
    .bind(crypto.randomUUID(),companyId,input.productId,location,type,delta,id,"TRANSFER:"+await sha256(key+":"+type),identity.userId,input.reason);
  try {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO retail_stock_transfers(id,company_id,source_branch_id,destination_branch_id,source_location_id,destination_location_id,product_id,quantity,actor_id,reason,idempotency_key,request_fingerprint) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)")
        .bind(id,companyId,branchId,destinationBranchId,input.sourceLocationId,input.destinationLocationId,input.productId,input.quantity,identity.userId,input.reason,key,fingerprint),
      await movement(input.sourceLocationId,"TRANSFER_OUT",-input.quantity),
      await movement(input.destinationLocationId,"TRANSFER_IN",input.quantity),
      auditStatement(env.DB,{companyId,actorId:identity.userId,action:"RETAIL_STOCK_TRANSFER_RECORDED",entityType:"RETAIL_TRANSFER",entityId:id,reason:input.reason,requestId,before:null,after:resultBody.data}),
      idempotencyStatement(env.DB,{companyId,scope:"RETAIL_STOCK_TRANSFER",key,fingerprint,status:201,body:resultBody,resourceType:"RETAIL_TRANSFER",resourceId:id})
    ]);
    return json(resultBody,201,requestId);
  }catch(error){
    const retry=await replayOrConflict(env.DB,companyId,"RETAIL_STOCK_TRANSFER",key,fingerprint,requestId);
    if(retry.response)return retry.response;
    if(/TRANSFER_|CHECK constraint failed|stock_quantity_after_mismatch|UNIQUE constraint failed/.test(String(error?.message||"")))
      return json({error:"transfer_stock_scope_or_serial_review_required",requestId},409,requestId);
    return json({error:"transfer_confirmation_unavailable_retry_same_key",requestId},503,requestId);
  }
}

export function normalizeReturnRequest(body) {
  if(!body||Object.keys(body).some(k=>!["receipt","items","confirmPhysicalReturn","reason"].includes(k))||
      !["DEFECTIVE","WRONG_ITEM","CUSTOMER_REQUEST","WARRANTY_REVIEW","OTHER"].includes(body.reason))return null;
  const normalized=normalizeHandoverRequest({receipt:body.receipt,items:body.items,confirmPhysicalHandover:body.confirmPhysicalReturn},true);
  return normalized ? {...normalized,reason:body.reason}:null;
}
async function recordReturnIntake(request,env,identity,membership,context) {
  const access=await requireWorkArea(request,membership,context,"RETAIL",["OWNER","ADMIN","MANAGER","CASHIER"]);
  if(access.response)return access.response;
  const parsed=await readJson(request,8192);
  if(parsed.error)return json({error:parsed.error,requestId:context.requestId},parsed.status,context.requestId);
  const input=normalizeReturnRequest(parsed.value),key=idempotencyKey(request);
  const {companyId,scopedBranchId:branchId,requestId}=context;
  if(!input||!key)return json({error:"invalid_return_intake",requestId},400,requestId);
  const fingerprint=await sha256(JSON.stringify(input));
  const find=async()=>env.DB.prepare("SELECT id,actor_id,request_fingerprint,recorded_at FROM retail_return_events WHERE company_id=?1 AND branch_id=?2 AND idempotency_key=?3").bind(companyId,branchId,key).first();
  const project=row=>({returnId:row.id,receiptNumber:input.receipt,recordedAt:row.recorded_at,status:"RECEIVED_FOR_INSPECTION",refundIssued:false,stockRestored:false});
  const replay=row=>row.actor_id===identity.userId&&row.request_fingerprint===fingerprint?json({data:project(row),idempotentReplay:true,requestId},200,requestId):json({error:"idempotency_key_payload_conflict",requestId},409,requestId);
  const old=await find();if(old)return replay(old);
  try{
    const inserted=await env.DB.prepare(`INSERT INTO retail_return_events(id,company_id,branch_id,sale_id,actor_id,idempotency_key,request_fingerprint,reason,items_json)
      SELECT ?4,?1,?2,s.id,?5,?6,?7,?8,?9 FROM sales s
      WHERE s.company_id=?1 AND s.branch_id=?2 AND s.receipt_number=?3 AND s.status IN ('COMPLETED','PARTIALLY_REFUNDED','REFUNDED')
       AND EXISTS(SELECT 1 FROM branches WHERE company_id=?1 AND id=?2 AND status='ACTIVE')
       AND EXISTS(SELECT 1 FROM companies WHERE id=?1 AND status='ACTIVE')
       AND EXISTS(SELECT 1 FROM staff_memberships sm WHERE sm.company_id=?1 AND sm.identity_subject=?5 AND sm.status='ACTIVE'
        AND (sm.role_key IN ('OWNER','ADMIN') OR (sm.role_key IN ('MANAGER','CASHIER') AND (sm.branch_id IS NULL OR sm.branch_id=?2)
        AND EXISTS(SELECT 1 FROM staff_work_assignments a WHERE a.company_id=?1 AND a.staff_membership_id=sm.id AND a.branch_id=?2 AND a.work_area='RETAIL' AND a.status='ACTIVE' AND a.duty_role IN ('OPERATOR','SUPERVISOR','APPROVER')))))
    `).bind(companyId,branchId,input.receipt,crypto.randomUUID(),identity.userId,key,fingerprint,input.reason,JSON.stringify(input.items)).run();
    const stored=await find();
    if(inserted.meta?.changes!==1)return stored?replay(stored):json({error:"return_purchase_not_available",requestId},409,requestId);
    return stored?json({data:project(stored),requestId},201,requestId):json({error:"return_confirmation_unavailable_retry_same_key",requestId},503,requestId);
  }catch(error){
    const existing=await find();if(existing)return replay(existing);
    if(/RETURN_|UNIQUE constraint failed/.test(String(error?.message||"")))return json({error:"return_quantity_or_serial_conflict",requestId},409,requestId);
    return json({error:"return_confirmation_unavailable_retry_same_key",requestId},503,requestId);
  }
}

export async function handleRetailWriteRoutes(request, env, identity, membership, context) {
  const url = new URL(request.url);
  if (url.pathname === "/v1/retail/returns" && request.method === "POST") return recordReturnIntake(request,env,identity,membership,context);
  if (url.pathname === "/v1/retail/transfers" && request.method === "POST") return recordStockTransfer(request,env,identity,membership,context);
  if (url.pathname === "/v1/retail/serial-units" && request.method === "POST") return registerSerialUnit(request,env,identity,membership,context);
  if (url.pathname === "/v1/retail/pickups" && request.method === "POST") return recordRetailHandover(request,env,identity,membership,context,true);
  if (url.pathname === "/v1/retail/handover" && request.method === "POST") {
    return recordRetailHandover(request,env,identity,membership,context);
  }
  if (url.pathname === "/v1/retail/collection-quote" && request.method === "POST") {
    return quoteRetailCollection(request, env, membership, context);
  }
  if (url.pathname === "/v1/cash/accounts" && request.method === "POST") {
    return createCashAccount(request, env, identity, membership, context);
  }
  if (url.pathname === "/v1/cash/sessions" && request.method === "POST") {
    return openCashSession(request, env, identity, membership, context);
  }
  const submit = url.pathname.match(/^\/v1\/cash\/sessions\/([A-Za-z0-9._:-]{1,80})\/submit$/);
  if (submit && request.method === "POST") {
    return submitCashSession(request, env, identity, membership, context, submit[1]);
  }
  const review = url.pathname.match(/^\/v1\/cash\/sessions\/([A-Za-z0-9._:-]{1,80})\/review$/);
  if (review && request.method === "POST") {
    return reviewCashSession(request, env, identity, membership, context, review[1]);
  }
  if (url.pathname === "/v1/stock/opening" && request.method === "POST") {
    return recordOpeningStock(request, env, identity, membership, context);
  }
  if (url.pathname === "/v1/sales" && request.method === "POST") {
    return createCashSale(request, env, identity, membership, context);
  }
  return null;
}

