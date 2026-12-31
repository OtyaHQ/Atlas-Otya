import { calculateSaleAmounts } from "./sales.mjs";
import { normalizeReceiptPhone, prepareReceiptRouting, resolveReceiptRecipient, receiptOwnerStatement } from "./customer-receipt-automatic.mjs";
import { normalizeRetailQuoteRequest, createRetailQuote, projectCashSaleReceipt } from "./retail-collection.mjs";
import { validateJournalLines } from "./ledger.mjs";
import { canPerformWorkAreaWrite } from "./work-assignments.mjs";
import { readJsonObject as readJson } from "./http-input.mjs";
import { dispatchGuestReceiptNotice, prepareGuestNoticeTransport } from "./guest-receipt-links.mjs";
import { normalizePurchaseReference } from "./purchase-lookup.mjs";

const MAX_UGX = 1_000_000_000_000;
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
  const key = clean(request.headers.get("idempotency-key"), 80);
  return /^[A-Za-z0-9._:-]{8,80}$/.test(key) ? key : "";
}

async function replayOrConflict(db, companyId, scope, key, fingerprint, requestId, saleActorScope = null) {
  const prior = await db.prepare(
    "SELECT request_fingerprint,response_status,response_body_json,resource_id FROM idempotency_records WHERE company_id=?1 AND operation_scope=?2 AND idempotency_key=?3 LIMIT 1"
  ).bind(companyId, scope, key).first();
  if (!prior) return { replay: false };
  // A company-wide idempotency key is not authorization to read another cashier's sale.
  // Verify the original actor/branch even after the cash session closes or rotates.
  if (saleActorScope) {
    const owned = await db.prepare(
      "SELECT id FROM sales WHERE company_id=?1 AND id=?2 AND branch_id=?3 AND actor_id=?4 AND idempotency_key=?5 LIMIT 1"
    ).bind(companyId, prior.resource_id, saleActorScope.branchId, saleActorScope.actorId, key).first();
    if (!owned) return { response: json({error:"idempotency_key_payload_conflict",requestId},409,requestId) };
  }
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

export function validateRetailSaleRequest(body) {
  if (clean(body?.paymentMethod, 24).toUpperCase() !== "CASH") {
    return { error: "payment_method_not_enabled", status: 422 };
  }
  const cashSessionId = clean(body?.cashSessionId, 80);
  if (!cashSessionId) return { error: "cash_session_required", status: 400 };
  if (!Array.isArray(body?.items) || body.items.length < 1 || body.items.length > 40) {
    return { error: "sale_requires_1_to_40_lines", status: 400 };
  }
  const seen = new Set();
  const items = [];
  for (const line of body.items) {
    const productId = clean(line?.productId, 80);
    const quantity = line?.quantity;
    if (!productId || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10_000 || seen.has(productId)) {
      return { error: "invalid_sale_items", status: 400 };
    }
    seen.add(productId);
    items.push({ productId, quantity });
  }
  const customerId = clean(body?.customerId, 80) || null;
  // A reviewed cash quote may supply the amount collected. It is a comparison,
  // not a client-selected price. Existing trusted callers without it stay
  // compatible; any new cashier UI must send the confirmed server quote total.
  const expectedTotalAmount = body?.expectedTotalAmount;
  if (expectedTotalAmount !== undefined && (!Number.isSafeInteger(expectedTotalAmount) || expectedTotalAmount <= 0 || expectedTotalAmount > MAX_UGX))
    return { error: "invalid_expected_cash_total", status: 400 };
  if (['customerSubject','identitySubject','recipientSubject'].some(key => Object.hasOwn(body,key)))
    return { error: 'customer_identity_must_be_resolved', status: 400 };
  const hasPhone = body?.customerPhone != null && body.customerPhone !== "";
  const customerPhone = hasPhone ? normalizeReceiptPhone(body.customerPhone) : null;
  if ((hasPhone && (!customerPhone || body.customerReceiptRequested !== true)) ||
      (!hasPhone && body.customerReceiptRequested === true))
    return { error: 'verified_customer_receipt_request_required', status: 400 };
  return { value: { cashSessionId, items, customerId, ...(expectedTotalAmount !== undefined ? {expectedTotalAmount} : {}), ...(customerPhone ? {customerPhone} : {}) } };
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
    "SELECT id FROM inventory_locations WHERE company_id=?1 AND branch_id=?2 AND code='MAIN' AND status='ACTIVE' LIMIT 1"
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
    ...(normalized.value.expectedTotalAmount !== undefined ? {expectedTotalAmount:normalized.value.expectedTotalAmount} : {}),
  };
  const routing = await prepareReceiptRouting(env, normalized.value.customerPhone);
  const fingerprint = await sha256(JSON.stringify({...saleInput, ...(routing.fingerprint ? {receiptRouting:routing.fingerprint} : {})}));
  const replay = await replayOrConflict(env.DB, context.companyId, "RETAIL_CASH_SALE", key, fingerprint, context.requestId, {branchId:context.scopedBranchId,actorId:identity.userId});
  if (replay.response) return replay.response;

  const session = await env.DB.prepare(
    "SELECT cs.id,cs.branch_id,cs.opened_by,cs.expected_closing_amount,cs.status,ca.id AS cash_account_id,ca.ledger_account_id,ca.work_area,ca.account_type FROM cash_sessions cs JOIN cash_accounts ca ON ca.company_id=cs.company_id AND ca.id=cs.cash_account_id WHERE cs.company_id=?1 AND cs.id=?2 LIMIT 1"
  ).bind(context.companyId, saleInput.cashSessionId).first();
  if (!session || session.branch_id !== context.scopedBranchId) return json({ error: "cash_session_not_found", requestId: context.requestId }, 404, context.requestId);
  if (session.status !== "OPEN" || session.work_area !== "RETAIL" || session.account_type !== "CASH_DRAWER") {
    return json({ error: "open_retail_cash_session_required", requestId: context.requestId }, 409, context.requestId);
  }
  if (session.opened_by !== identity.userId && !context.privileged) {
    return json({ error: "cash_session_operator_mismatch", requestId: context.requestId }, 403, context.requestId);
  }

  if (saleInput.customerId) {
    const customer = await env.DB.prepare(
      "SELECT id FROM customers WHERE company_id=?1 AND id=?2 AND status='ACTIVE' LIMIT 1"
    ).bind(context.companyId, saleInput.customerId).first();
    if (!customer) return json({ error: "active_customer_required", requestId: context.requestId }, 404, context.requestId);
  }

  const productIds = saleInput.items.map(item => item.productId);
  const placeholders = productIds.map((_, index) => "?"+(index+2)).join(",");
  const productResult = await env.DB.prepare(
    "SELECT id,sku,name,cost_amount,selling_amount,track_stock,status FROM products WHERE company_id=?1 AND id IN ("+placeholders+")"
  ).bind(context.companyId, ...productIds).all();
  const products = productResult.results || [];
  const productMap = new Map(products.map(product => [product.id, product]));
  if (productMap.size !== productIds.length || products.some(product => product.status !== "ACTIVE")) {
    return json({ error: "active_products_required", requestId: context.requestId }, 409, context.requestId);
  }

  const location = await env.DB.prepare(
    "SELECT id FROM inventory_locations WHERE company_id=?1 AND branch_id=?2 AND code='MAIN' AND status='ACTIVE' LIMIT 1"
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

  if (saleInput.expectedTotalAmount !== undefined && saleInput.expectedTotalAmount !== amounts.value.totalAmount) {
    return json({error:"retail_total_changed",requestId:context.requestId},409,context.requestId);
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

  // Identity lookup is optional: a verified/consented recipient is assigned
  // atomically with the receipt; unavailable identity falls back to paper.
  const recipient = await resolveReceiptRecipient(request, env, identity, context, normalized.value.customerPhone, routing);
  const saleId = crypto.randomUUID();
  const paymentId = crypto.randomUUID();
  const journalId = crypto.randomUUID();
  const receiptDate = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10).replace(/-/g, "");
  const receiptNumber = "OTY-" + receiptDate + "-" + saleId.slice(0, 8).toUpperCase();
  const journalNumber = "JRN-" + journalId.slice(0, 12).toUpperCase();
  const issuedReceiptId = crypto.randomUUID();
  // The legacy receipt schema requires a unique verification hash. This
  // random, server-only value is never retained or issued as a claim code.
  // Customer access must be through authenticated account ownership instead.
  const reservedVerificationHash = await sha256(crypto.randomUUID() + crypto.randomUUID());
  // Construct the receipt from server-resolved product/price snapshots, not
  // the request. Never include cost, cash-session, actor or customer PII.
  const receiptSnapshot = {
    version: 1, receiptNumber, currency: "UGX", paymentMethod: "CASH",
    subtotalAmount: amounts.value.subtotalAmount, discountAmount: amounts.value.discountAmount,
    taxAmount: amounts.value.taxAmount, totalAmount: amounts.value.totalAmount,
    lines: amounts.value.lines.map(line => ({
      name: productMap.get(line.productId).name,
      quantity: line.quantity,
      unitPriceAmount: line.unitPriceAmount,
      discountAmount: line.discountAmount,
      lineTotalAmount: line.lineTotalAmount,
    })),
  };
  const resultBody = {
    data: {
      id: saleId, receiptNumber, issuedReceiptId, status: "COMPLETED", currency: "UGX",
      subtotalAmount: amounts.value.subtotalAmount, discountAmount: 0, taxAmount: 0,
      totalAmount: amounts.value.totalAmount,
      cashSessionId: session.id,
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
    // Issuance and its database-triggered audit event commit with the sale,
    // payment, stock, journal and idempotency record; no external delivery.
    env.DB.prepare(
      "INSERT INTO issued_receipts (id,company_id,branch_id,receipt_number,receipt_kind,source_type,source_id,issue_status,currency,total_amount,receipt_snapshot_json,verification_token_hash,idempotency_key,issued_by) VALUES (?1,?2,?3,?4,'RETAIL_SALE','SALE',?5,'ISSUED','UGX',?6,?7,?8,?9,?10)"
    ).bind(issuedReceiptId, context.companyId, context.scopedBranchId, receiptNumber, saleId,
      amounts.value.totalAmount, JSON.stringify(receiptSnapshot), reservedVerificationHash,
      "RETAIL_SALE:" + saleId, identity.userId),
    ...(recipient ? [receiptOwnerStatement(env.DB,{companyId:context.companyId,receiptId:issuedReceiptId,subject:recipient,actorId:identity.userId})] : []),
    env.DB.prepare(
      "UPDATE cash_sessions SET expected_closing_amount=COALESCE(expected_closing_amount,opening_amount)+?1 WHERE company_id=?2 AND id=?3 AND status='OPEN'"
    ).bind(amounts.value.totalAmount, context.companyId, session.id),
    auditStatement(env.DB, {
      companyId: context.companyId, actorId: identity.userId, action: "RETAIL_CASH_SALE_POSTED",
      entityType: "SALE", entityId: saleId, reason: "Cash sale posted against open retail cash session",
      requestId: context.requestId, before: null, after: resultBody.data,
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
    const existing = await replayOrConflict(env.DB, context.companyId, "RETAIL_CASH_SALE", key, fingerprint, context.requestId, {branchId:context.scopedBranchId,actorId:identity.userId});
    if (existing.response) return existing.response;
    const message = String(error?.message || "");
    if (message.includes("UNIQUE constraint failed") || message.includes("stock_quantity_after_mismatch")
      || message.includes("sale_requires_open_retail_cash_session")) {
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
    "SELECT id,sku,name,selling_amount,currency,track_stock,status FROM products WHERE company_id=?1 AND id IN ("+placeholders+")"
  ).bind(context.companyId,...productIds).all();
  const location = await env.DB.prepare(
    "SELECT id FROM inventory_locations WHERE company_id=?1 AND branch_id=?2 AND code='MAIN' AND status='ACTIVE' LIMIT 1"
  ).bind(context.companyId,context.scopedBranchId).first();
  if (!location) return json({error:"active_inventory_location_required",requestId:context.requestId},409,context.requestId);
  const stock = await env.DB.prepare(
    "SELECT product_id,COALESCE(SUM(quantity_delta),0) AS quantity_on_hand FROM stock_movements WHERE company_id=?1 AND location_id=?2 AND product_id IN ("+productIds.map((_,index)=>"?"+(index+3)).join(",")+") GROUP BY product_id"
  ).bind(context.companyId,location.id,...productIds).all();
  const quoted = createRetailQuote(items,(result.results || []).map(p=>({...p,track_stock:Number(p.track_stock)})),new Map((stock.results || []).map(row=>[row.product_id,Number(row.quantity_on_hand)])));
  if (quoted.error) return json({error:quoted.error,requestId:context.requestId},quoted.status,context.requestId);
  return json({data:quoted.value,requestId:context.requestId},200,context.requestId);
}

export async function handleRetailWriteRoutes(request, env, identity, membership, context) {
  const url = new URL(request.url);
  // A consented guest notice is a separate post-sale action, not a second
  // checkout or an arbitrary SMS. Only the recording actor may request it
  // during the checkout handoff window. The receipt remains independently
  // printable regardless of the notification outcome.
  if (url.pathname === "/v1/retail/guest-receipt-notice") {
    if(request.method!=="POST"||url.search)return json({error:"invalid_request"},400,context.requestId);
    const access=await requireWorkArea(request,membership,context,"RETAIL",["OWNER","ADMIN","MANAGER","CASHIER"]);
    if(access.response)return access.response;
    const scope={companyId:context.companyId,branchId:context.scopedBranchId,actorId:identity.userId,authorizedRetail:identity.emailVerified===true};
    if(!scope.authorizedRetail)return json({error:"verified_staff_required"},403,context.requestId);
    if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type")||""))return json({error:"invalid_request"},400,context.requestId);
    const parsed=await readJson(request,1024);
    if(parsed.error)return json({error:parsed.error},parsed.status,context.requestId);
    const value=parsed.value;
    const reference=normalizePurchaseReference(value.receiptReference);
    const phone=typeof value.phone==="string"?value.phone:null;
    if(Object.keys(value).length!==5||value.channel!=="PRINT_SMS"||value.customerConfirmed!==true||
       value.phoneConfirmed!==true||!reference||reference!==value.receiptReference||!phone||!/^\+2567\d{8}$/.test(phone))
      return json({error:"explicit_guest_receipt_confirmation_required"},400,context.requestId);
    const transport=await prepareGuestNoticeTransport(request,env,scope);
    if(!transport)return json({error:"guest_notice_unavailable"},503,context.requestId);
    // Restrict the paid notification to this precise recent, committed sale.
    // No link or phone is exposed to staff via this response.
    const sale=await env.DB.prepare(`SELECT id FROM sales
      WHERE company_id=?1 AND branch_id=?2 AND receipt_number=?3 AND actor_id=?4
      AND status='COMPLETED' AND datetime(completed_at)>=datetime('now','-15 minutes')
      AND datetime(completed_at)<=datetime('now') LIMIT 1`)
      .bind(scope.companyId,scope.branchId,reference,scope.actorId).first();
    if(!sale)return json({error:"guest_notice_unavailable"},404,context.requestId);
    const outcome=await dispatchGuestReceiptNotice(env,scope,value,transport);
    return json({data:{status:outcome.status}},200,context.requestId);
  }
  // Read-only recovery after a lost response. The key is not proof of ownership.
  if (url.pathname === "/v1/retail/cash-sale-status" && request.method === "GET") {
    const access = await requireWorkArea(request, membership, context, "RETAIL", ["OWNER","ADMIN","MANAGER","CASHIER"]);
    if (access.response) return access.response;
    const key=request.headers.get("idempotency-key") || "";
    if (!/^[A-Za-z0-9._:-]{8,80}$/.test(key)) return json({error:"idempotency_key_required",requestId:context.requestId},400,context.requestId);
    const row=await env.DB.prepare(
      "SELECT receipt_number,status,total_amount,currency FROM sales WHERE company_id=?1 AND branch_id=?2 AND actor_id=?3 AND idempotency_key=?4 LIMIT 1"
    ).bind(context.companyId,context.scopedBranchId,identity.userId,key).first();
    if (!row) return json({error:"cash_sale_not_observed",requestId:context.requestId},404,context.requestId);
    return json({data:{receiptNumber:row.receipt_number,status:row.status,totalAmount:row.total_amount,currency:row.currency},requestId:context.requestId},200,context.requestId);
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
