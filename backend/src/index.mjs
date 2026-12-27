import {
  assignmentMatchesScope,
  canManageWorkAssignments,
  canPerformWorkAreaWrite,
  WORK_AREAS,
  normalizeAssignmentStatus,
  normalizeWorkAssignment,
} from "./work-assignments.mjs";
import {
  handleMyProviderOperatorAssignments,
  handleProviderOperatorRoutes,
} from "./provider-operators.mjs";
import {
  handleStaffInvitationAcceptance,
  handleStaffInvitationManagement,
  handleStaffMembershipStatusManagement,
  dispatchOpointStaffAccountOutbox,
} from "./staff-invitations.mjs";
import { handleRetailWriteRoutes } from "./retail-operations.mjs";
import { PURCHASE_LOOKUP_SQL, normalizePurchaseReference, projectPurchaseLookup } from "./purchase-lookup.mjs";
import { projectRetailSaleHistory } from "./retail-collection.mjs";
import { handleGovernanceRoutes } from "./governance.mjs";
import { handleHrRoutes } from "./hr.mjs";
import { handleFinanceRoutes } from "./finance.mjs";
import { readJsonObject as readJson } from "./http-input.mjs";
import { handleCustomerReceiptHistory } from "./customer-receipt-history.mjs";

const REQUIRED_TABLES = [
  "companies", "branches", "staff_memberships", "company_creation_requests", "idempotency_records",
  "inventory_locations", "ledger_accounts", "cash_accounts", "products", "product_categories",
  "customers", "suppliers", "stock_movements", "sales", "sale_lines", "sale_payments",
  "cash_sessions", "purchase_orders", "purchase_order_lines", "business_expenses",
  "reconciliation_sessions", "reconciliation_items", "journal_entries", "journal_lines",
  "payment_intents", "payment_attempts", "payment_reversals", "agency_operations",
  "biller_catalog", "opoint_schema_migrations", "audit_events", "integration_status",
  "staff_work_assignments", "staff_work_assignment_events", "staff_invitations", "staff_invitation_events", "staff_membership_events", "stored_files",
  "departments", "job_positions", "employee_profiles", "employee_assignments",
  "employee_permission_grants", "employee_documents", "company_assets", "company_sim_details",
  "asset_assignments", "provider_relationships", "provider_outlet_accounts", "provider_operator_profiles",
  "provider_balance_observations", "capture_records", "capture_extractions", "provider_statement_imports",
  "provider_transaction_records", "provider_statement_rows", "provider_message_captures",
  "issued_receipts", "receipt_events", "customer_receipt_owners", "retail_handover_events", "retail_serial_units", "retail_serial_allocations", "retail_pickup_events", "retail_pickup_serials", "retail_stock_transfers", "retail_return_events", "retail_return_serials",
  "governance_documents", "company_legal_profiles", "company_legal_profile_events",
  "compliance_obligations", "compliance_obligation_events", "governance_document_events",
];
const REQUIRED_INDEXES = [
  "idx_reconciliation_company_branch_type_date_without_provider", "idx_retail_serial_product_branch", "idx_retail_serial_sale", "idx_retail_pickup_sale", "idx_retail_return_sale", "idx_customer_receipt_owner_subject",
];
const REQUIRED_GUARDS = [
  "companies_single_company_guard", "branches_one_active_primary_per_company", "branch_primary_status_guard",
  "journal_entry_branch_company_insert", "journal_entry_branch_company_update", "journal_entry_branch_delete_guard", "journal_entry_branch_identity_update_guard",
  "trg_journal_post_balance_guard",
  "trg_journal_entry_update_posted_guard",
  "trg_journal_entry_delete_posted_guard",
  "trg_stock_movement_balance_guard",
  "staff_work_assignment_events_no_update",
  "staff_work_assignment_events_no_delete",
  "provider_transaction_records_guard",
  "provider_balance_observations_no_update",
  "provider_balance_observations_no_delete",
  "provider_transaction_records_no_update",
  "provider_transaction_records_no_delete",
  "provider_outlet_account_active_guard",
  "retail_transfer_scope_guard", "retail_transfer_stock_guard", "retail_transfer_movement_no_update", "retail_transfer_movement_no_delete", "retail_return_scope_guard", "retail_return_quantity_guard", "retail_return_serial_guard", "retail_return_serial_insert", "retail_return_serial_link_guard", "retail_stock_transfers_no_update", "retail_stock_transfers_no_delete", "retail_return_events_no_update", "retail_return_events_no_delete", "retail_return_serials_no_update", "retail_return_serials_no_delete",
  "retail_serial_registration_guard", "retail_serial_allocation_guard", "retail_serial_receipt_guard", "retail_pickup_scope_guard", "legacy_handover_pickup_guard", "retail_pickup_quantity_guard", "retail_pickup_serial_guard", "retail_pickup_serial_insert", "retail_pickup_serial_link_guard",
  "retail_serial_units_no_update", "retail_serial_units_no_delete", "retail_serial_allocations_no_update", "retail_serial_allocations_no_delete", "retail_pickup_events_no_update", "retail_pickup_events_no_delete", "retail_pickup_serials_no_update", "retail_pickup_serials_no_delete",
  "retail_handover_scope_guard", "retail_handover_quantity_guard", "retail_handover_no_update", "retail_handover_no_delete",
  "issued_receipts_source_guard",
  "customer_receipt_owner_insert_guard", "customer_receipt_owners_immutable", "customer_receipt_owners_retained",
  "issued_receipts_no_delete",
  "issued_receipt_events_no_update",
  "issued_receipt_events_no_delete",
  "provider_operator_account_relationship_guard",
  "company_sim_asset_type_guard",
  "issued_receipts_void_only",
  "issued_receipts_record_issue",
  "issued_receipts_record_void",
  "provider_message_captures_no_delete",
  "provider_message_captures_review_only",
  "provider_operator_active_insert_guard",
  "provider_operator_active_update_guard",
  "employee_provider_grant_active_insert_guard",
  "employee_provider_grant_active_update_guard",
  "mobile_money_assignment_deactivation_revokes_provider_access",
  "staff_work_assignment_revoked_terminal",
  "staff_invitations_terminal_status_guard",
  "staff_invitations_core_fields_immutable",
  "staff_invitations_delivery_transition_guard",
  "staff_invitations_acceptance_guard",
  "staff_invitation_events_no_update",
  "staff_invitation_events_no_delete",
  "staff_memberships_owner_status_guard",
  "staff_memberships_role_transfer_guard",
  "staff_memberships_revoked_terminal",
  "staff_memberships_no_delete",
  "staff_membership_status_cascade_work_assignments",
  "staff_membership_events_no_update",
  "staff_membership_events_no_delete",
  "sale_requires_open_retail_cash_session",
  "cash_session_status_transition_guard",
  "cash_session_close_metadata_guard",
  "cash_provider_float_insert_guard", "cash_provider_float_update_guard",
  "provider_outlet_float_account_guard", "provider_outlet_float_account_update_guard",
  "agency_operation_manual_operator_guard", "agency_operation_cash_session_balance",
  "provider_float_nonnegative_balance_guard",
  "company_legal_profile_events_no_update", "company_legal_profile_events_no_delete",
  "company_legal_profile_evidence_guard_insert", "company_legal_profile_evidence_guard_update",
  "governance_document_file_company_guard_insert", "governance_document_file_company_guard_update",
  "governance_document_independent_reviewer_guard", "governance_document_verification_guard",
  "governance_document_events_no_update", "governance_document_events_no_delete",
  "compliance_responsible_membership_guard_insert", "compliance_responsible_membership_guard_update",
  "compliance_obligation_events_no_update", "compliance_obligation_events_no_delete",
  "compliance_filed_obligation_guard_insert", "compliance_filed_obligation_guard",
];

const json = (body, status = 200, requestId = undefined) => new Response(JSON.stringify(body), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "permissions-policy": "camera=(), microphone=(), geolocation=()",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    ...(requestId ? { "x-request-id": requestId } : {}),
  },
});

const clean = (value, max = 160) => typeof value === "string"
  ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max)
  : "";

export function normalizeCompanyName(value) {
  return clean(value, 120).replace(/\s+/g, " ");
}

export function normalizeSlug(value) {
  return normalizeCompanyName(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32) || "company";
}

export function isUGXAmount(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000_000;
}

export function maskPhone(value) {
  if (typeof value !== "string" || !value) return null;
  const digits = value.replace(/[^0-9]/g, "");
  if (digits.length <= 4) return "****";
  return "••••••" + digits.slice(-4);
}

export function maskEmail(value) {
  if (typeof value !== "string" || !value.includes("@")) return null;
  const [local, domain] = value.split("@");
  return (local.slice(0, 1) || "*") + "***@" + domain;
}

export function parseProductInput(body) {
  const sku = clean(body?.sku, 40).toUpperCase();
  const name = clean(body?.name, 160);
  const costAmount = body?.costAmount ?? 0;
  const sellingAmount = body?.sellingAmount;
  const unitOfMeasure = clean(body?.unitOfMeasure ?? "piece", 24) || "piece";
  if (!/^[A-Z0-9][A-Z0-9._-]{1,39}$/.test(sku)) return { error: "invalid_sku" };
  if (!name) return { error: "product_name_required" };
  if (!isUGXAmount(costAmount) || !isUGXAmount(sellingAmount)) return { error: "amounts_must_be_whole_ugx" };
  return { value: { sku, name, costAmount, sellingAmount, unitOfMeasure } };
}

async function sha256(value) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(value))));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

// Scope identifiers are security selectors, never display text. Reject
// duplicates, conflicting header/query values and oversized IDs rather than
// silently trimming or truncating them into a different resource identifier.
function exactScope(request, params, name, header) {
  const values = params.getAll(name);
  const supplied = request.headers.get(header);
  const valid = value => typeof value === "string" && /^[A-Za-z0-9._:-]{1,80}$/.test(value);
  if (values.length > 1 || (values.length === 1 && !valid(values[0])) ||
      (supplied !== null && !valid(supplied))) return { error: "invalid_scope_identifier" };
  if (supplied !== null && values.length === 1 && supplied !== values[0])
    return { error: "scope_selector_conflict" };
  return { value: supplied ?? values[0] ?? null };
}

async function verifyIdentity(request, env) {
  const authorization = request.headers.get("authorization") || "";
  if (!/^Bearer [A-Za-z0-9._~+/-]+=*$/.test(authorization) || authorization.length > 8192) return { response: json({ error: "unauthorized" }, 401) };
  if (!env.OID?.fetch) return { response: json({ error: "identity_service_unavailable" }, 503) };
  try {
    const response = await env.OID.fetch(new Request("https://oid/auth/verify", {
      method: "GET",
      headers: { authorization, accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    }));
    if (response.status === 401 || response.status === 403) {
      void response.body?.cancel().catch(() => {});
      return { response: json({ error: "unauthorized" }, 401) };
    }
    // A temporary OID outage or rate limit is not evidence that the user token
    // is invalid. Return 503 so the browser preserves its session and can retry.
    if (!response.ok || !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") || "")) {
      void response.body?.cancel().catch(() => {});
      return { response: json({ error: "identity_service_unavailable" }, 503) };
    }
    const parsed = await readJson(response, 16_384);
    if (parsed.error) return { response: json({ error: "identity_service_unavailable" }, 503) };
    const data = parsed.value;
    if (data?.ok !== true || typeof data.user_id !== "string" || !data.user_id ||
        data.user_id.length > 256 || /[\s\u0000-\u001f\u007f]/.test(data.user_id)) {
      return { response: json({ error: "unauthorized" }, 401) };
    }
    return {
      identity: {
        userId: data.user_id,
        email: typeof data.email === "string" && data.email.length <= 254 && !/[\s\u0000-\u001f\u007f]/.test(data.email) ? data.email.toLowerCase() : null,
        emailVerified: data.email_verified === true || data.email_verified === 1 || data.email_verified === "true",
      },
    };
  } catch {
    return { response: json({ error: "identity_service_unavailable" }, 503) };
  }
}

async function companyMemberships(env, userId) {
  const result = await env.DB.prepare(
    "SELECT sm.id AS membership_id, sm.company_id, sm.branch_id, sm.display_name, sm.email, sm.role_key, sm.status, c.slug AS company_slug, c.display_name AS company_name, c.status AS company_status, b.name AS branch_name FROM staff_memberships sm JOIN companies c ON c.id = sm.company_id LEFT JOIN branches b ON b.id = sm.branch_id AND b.company_id = sm.company_id WHERE sm.identity_subject = ?1 AND sm.status = 'ACTIVE' AND c.status IN ('SETUP','ACTIVE') ORDER BY c.display_name"
  ).bind(userId).all();
  return result.results || [];
}

async function requireMembership(env, userId, companyId) {
  if (!companyId || companyId.length > 80) return null;
  return env.DB.prepare(
    "SELECT sm.id AS membership_id, sm.company_id, sm.branch_id, sm.display_name, sm.email, sm.role_key, sm.status, c.display_name AS company_name, c.status AS company_status FROM staff_memberships sm JOIN companies c ON c.id = sm.company_id WHERE sm.identity_subject = ?1 AND sm.company_id = ?2 AND sm.status = 'ACTIVE' AND c.status IN ('SETUP','ACTIVE') LIMIT 1"
  ).bind(userId, companyId).first();
}

async function resolveOpointSecret(value) {
  if (typeof value === "string") return value.trim();
  if (!value || typeof value.get !== "function") return "";
  try {
    const secret = await value.get();
    return typeof secret === "string" ? secret.trim() : "";
  } catch {
    return "";
  }
}

async function handleOpointPhoneVerification(request, env, membership, url, requestId) {
  const match = url.pathname.match(/^\/v1\/account\/phone\/(request|verify)$/);
  if (!match) return null;
  if (request.method !== "POST") {
    return json({ error: "method_not_allowed", requestId }, 405, requestId);
  }
  if (!membership || membership.status !== "ACTIVE") {
    return json({ error: "company_access_denied", requestId }, 403, requestId);
  }
  if (env.PHONE_VERIFICATION_ENABLED !== "true") {
    return json({ error: "phone_verification_disabled", requestId }, 503, requestId);
  }
  if (!env.OID?.fetch) {
    return json({ error: "identity_service_unavailable", requestId }, 503, requestId);
  }

  const serviceToken = await resolveOpointSecret(env.OPOINT_PHONE_SERVICE_TOKEN);
  if (serviceToken.length < 32 || serviceToken.length > 512) {
    return json({ error: "phone_verification_unavailable", requestId }, 503, requestId);
  }

  const parsed = await readJson(request, 4096);
  if (parsed.error) return json({ error: parsed.error, requestId }, parsed.status, requestId);

  let payload;
  if (match[1] === "request") {
    const phoneNumber = clean(parsed.value.phone_number, 24);
    if (!/^\+256[0-9]{9}$/.test(phoneNumber)) {
      return json({ error: "invalid_uganda_phone_number", requestId }, 400, requestId);
    }
    payload = { phone_number: phoneNumber };
  } else {
    const otp = clean(parsed.value.otp, 8).toUpperCase();
    if (!/^[A-Z][0-9]{4}$/.test(otp)) {
      return json({ error: "invalid_or_expired_verification_code", requestId }, 400, requestId);
    }
    payload = { otp };
  }

  const authorization = request.headers.get("authorization") || "";
  try {
    const upstream = await env.OID.fetch(new Request(
      "https://oid/internal/opoint/phone/" + match[1],
      {
        method: "POST",
        headers: {
          authorization,
          "content-type": "application/json",
          accept: "application/json",
          "x-otya-service": "opoint",
          "x-otya-service-token": serviceToken,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      },
    ));
    const body = await upstream.text();
    return new Response(body, {
      status: upstream.status,
      headers: {
        "content-type": upstream.headers.get("content-type") || "application/json; charset=utf-8",
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        ...(requestId ? { "x-request-id": requestId } : {}),
      },
    });
  } catch (error) {
    console.error("[opoint] Opoint phone verification service unavailable", { type: error?.name || "Error" });
    return json({ error: "identity_service_unavailable", requestId }, 503, requestId);
  }
}

async function requireWorkAreaAssignment(env, membership, branchId, workArea) {
  if (canManageWorkAssignments(membership.role_key)) {
    return { ok: true, assignment: null };
  }
  if (!branchId) return { ok: false, status: 400, error: "branch_selection_required" };
  if (membership.branch_id && membership.branch_id !== branchId) {
    return { ok: false, status: 403, error: "branch_access_denied" };
  }
  const assignment = await env.DB.prepare(
    "SELECT a.id,a.company_id,a.staff_membership_id,a.branch_id,a.work_area,a.duty_role,a.status FROM staff_work_assignments a JOIN branches b ON b.company_id=a.company_id AND b.id=a.branch_id WHERE a.company_id=?1 AND a.staff_membership_id=?2 AND a.branch_id=?3 AND a.work_area=?4 AND a.status='ACTIVE' AND b.status='ACTIVE' LIMIT 1"
  ).bind(membership.company_id, membership.membership_id, branchId, workArea).first();
  return assignmentMatchesScope(assignment, {
    companyId: membership.company_id,
    staffMembershipId: membership.membership_id,
    branchId,
    workArea,
  }) ? { ok: true, assignment } : { ok: false, status: 403, error: "work_area_assignment_required" };
}

async function handleWorkAssignmentRoutes(request, env, identity, membership, url, requestId) {
  const listPath = url.pathname === "/v1/staff/work-assignments";
  const createPath = listPath && request.method === "POST";
  const readPath = listPath && request.method === "GET";
  const statusMatch = url.pathname.match(/^\/v1\/staff\/work-assignments\/([A-Za-z0-9._:-]{1,80})\/status$/);
  if (!createPath && !readPath && !(statusMatch && request.method === "POST")) return null;
  if (!canManageWorkAssignments(membership.role_key)) {
    return json({ error: "work_assignment_management_forbidden", requestId }, 403, requestId);
  }

  if (readPath) {
    const branchId = clean(url.searchParams.get("branchId"), 80) || null;
    if (!canManageWorkAssignments(membership.role_key) && membership.branch_id && branchId && membership.branch_id !== branchId) {
      return json({ error: "branch_access_denied", requestId }, 403, requestId);
    }
    const scopedBranchId = canManageWorkAssignments(membership.role_key) ? branchId : (membership.branch_id || branchId);
    const rows = await env.DB.prepare(
      "SELECT a.id,a.staff_membership_id,sm.display_name,sm.email,sm.role_key AS membership_role,a.branch_id,b.name AS branch_name,a.work_area,a.duty_role,a.status,a.reason,a.created_by,a.created_at,a.updated_at,a.suspended_at,a.revoked_at FROM staff_work_assignments a JOIN staff_memberships sm ON sm.company_id=a.company_id AND sm.id=a.staff_membership_id JOIN branches b ON b.company_id=a.company_id AND b.id=a.branch_id WHERE a.company_id=?1 AND (?2 IS NULL OR a.branch_id=?2) ORDER BY b.name,sm.display_name,a.work_area LIMIT 500"
    ).bind(membership.company_id, scopedBranchId).all();
    return json({ data: rows.results || [], requestId }, 200, requestId);
  }

  if (createPath) {
    const parsed = await readJson(request);
    if (parsed.error) return json({ error: parsed.error, requestId }, parsed.status, requestId);
    const normalized = normalizeWorkAssignment(parsed.value);
    if (normalized.error) return json({ error: normalized.error, requestId }, 400, requestId);
    const input = normalized.value;
    const idempotencyKey = request.headers.get("idempotency-key") || "";
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
      return json({ error: "idempotency_key_required", requestId }, 400, requestId);
    }
    const fingerprint = await sha256(JSON.stringify(input));
    const prior = await env.DB.prepare(
      "SELECT id,request_fingerprint,status,staff_membership_id,branch_id,work_area,duty_role FROM staff_work_assignments WHERE company_id=?1 AND idempotency_key=?2 LIMIT 1"
    ).bind(membership.company_id, idempotencyKey).first();
    if (prior) {
      if (prior.request_fingerprint !== fingerprint) {
        return json({ error: "idempotency_key_reused_with_different_request", requestId }, 409, requestId);
      }
      return json({ data: prior, idempotentReplay: true, requestId }, 200, requestId);
    }
    const [staff, branch] = await Promise.all([
      env.DB.prepare(
        "SELECT id,role_key,status FROM staff_memberships WHERE company_id=?1 AND id=?2 LIMIT 1"
      ).bind(membership.company_id, input.staffMembershipId).first(),
      env.DB.prepare(
        "SELECT id,status FROM branches WHERE company_id=?1 AND id=?2 LIMIT 1"
      ).bind(membership.company_id, input.branchId).first(),
    ]);
    if (!staff || staff.status !== "ACTIVE") return json({ error: "active_staff_membership_required", requestId }, 409, requestId);
    if (["OWNER","ADMIN"].includes(staff.role_key)) return json({ error: "privileged_members_do_not_need_work_assignments", requestId }, 400, requestId);
    if (!branch || branch.status !== "ACTIVE") return json({ error: "active_branch_required", requestId }, 409, requestId);

    const assignmentId = crypto.randomUUID();
    const eventId = crypto.randomUUID();
    try {
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO staff_work_assignments (id,company_id,staff_membership_id,branch_id,work_area,duty_role,status,idempotency_key,request_fingerprint,reason,created_by) VALUES (?1,?2,?3,?4,?5,?6,'ACTIVE',?7,?8,?9,?10)"
        ).bind(assignmentId, membership.company_id, input.staffMembershipId, input.branchId, input.workArea, input.dutyRole, idempotencyKey, fingerprint, input.reason, identity.userId),
        env.DB.prepare(
          "INSERT INTO staff_work_assignment_events (id,company_id,assignment_id,event_type,previous_status,new_status,actor_id,reason) VALUES (?1,?2,?3,'CREATED',NULL,'ACTIVE',?4,?5)"
        ).bind(eventId, membership.company_id, assignmentId, identity.userId, input.reason),
        env.DB.prepare(
          "INSERT INTO audit_events (id,company_id,actor_id,action,entity_type,entity_id,reason,request_id,before_state_json,after_state_json) VALUES (?1,?2,?3,'STAFF_WORK_ASSIGNMENT_CREATED','STAFF_WORK_ASSIGNMENT',?4,?5,?6,NULL,?7)"
        ).bind(crypto.randomUUID(), membership.company_id, identity.userId, assignmentId, input.reason, requestId, JSON.stringify({ ...input, status: "ACTIVE" })),
      ]);
      return json({
        data: { id: assignmentId, ...input, status: "ACTIVE", createdBy: identity.userId },
        requestId,
      }, 201, requestId);
    } catch (error) {
      if (String(error?.message || "").includes("UNIQUE constraint failed")) {
        return json({ error: "active_work_assignment_already_exists", requestId }, 409, requestId);
      }
      console.error("[opoint] work assignment creation failed", { type: error?.name || "Error" });
      return json({ error: "work_assignment_creation_failed", requestId }, 500, requestId);
    }
  }

  const assignmentId = decodeURIComponent(statusMatch[1]);
  const parsed = await readJson(request);
  if (parsed.error) return json({ error: parsed.error, requestId }, parsed.status, requestId);
  const normalized = normalizeAssignmentStatus(parsed.value);
  if (normalized.error) return json({ error: normalized.error, requestId }, 400, requestId);
  const next = normalized.value;
  const current = await env.DB.prepare(
    "SELECT id,status,staff_membership_id,branch_id,work_area,duty_role FROM staff_work_assignments WHERE company_id=?1 AND id=?2 LIMIT 1"
  ).bind(membership.company_id, assignmentId).first();
  if (!current) return json({ error: "work_assignment_not_found", requestId }, 404, requestId);
  if (current.status === next.status) return json({ data: current, idempotentReplay: true, requestId }, 200, requestId);
  if (current.status === "REVOKED") return json({ error: "revoked_assignment_is_terminal", requestId }, 409, requestId);
  if (next.status === "ACTIVE" && current.status !== "SUSPENDED") {
    return json({ error: "only_suspended_assignments_can_be_resumed", requestId }, 409, requestId);
  }
  if (next.status === "SUSPENDED" && current.status !== "ACTIVE") {
    return json({ error: "only_active_assignments_can_be_suspended", requestId }, 409, requestId);
  }
  const eventType = next.status === "ACTIVE" ? "RESUMED" : next.status;
  try {
    const changed = await env.DB.batch([
      env.DB.prepare(
        "UPDATE staff_work_assignments SET status=?1,updated_at=CURRENT_TIMESTAMP,suspended_by=CASE WHEN ?1='SUSPENDED' THEN ?2 ELSE NULL END,suspended_at=CASE WHEN ?1='SUSPENDED' THEN CURRENT_TIMESTAMP ELSE NULL END,revoked_by=CASE WHEN ?1='REVOKED' THEN ?2 ELSE NULL END,revoked_at=CASE WHEN ?1='REVOKED' THEN CURRENT_TIMESTAMP ELSE NULL END WHERE company_id=?3 AND id=?4 AND status=?5"
      ).bind(next.status, identity.userId, membership.company_id, assignmentId, current.status),
      env.DB.prepare(
        "INSERT INTO staff_work_assignment_events (id,company_id,assignment_id,event_type,previous_status,new_status,actor_id,reason) SELECT ?1,?2,?3,?4,?5,?6,?7,?8 WHERE changes()=1"
      ).bind(crypto.randomUUID(), membership.company_id, assignmentId, eventType, current.status, next.status, identity.userId, next.reason),
      env.DB.prepare(
        "INSERT INTO audit_events (id,company_id,actor_id,action,entity_type,entity_id,reason,request_id,before_state_json,after_state_json) SELECT ?1,?2,?3,?4,'STAFF_WORK_ASSIGNMENT',?5,?6,?7,?8,?9 WHERE changes()=1"
      ).bind(crypto.randomUUID(), membership.company_id, identity.userId, `STAFF_WORK_ASSIGNMENT_${eventType}`, assignmentId, next.reason, requestId, JSON.stringify(current), JSON.stringify({ ...current, status: next.status })),
    ]);
    if (Number(changed?.[0]?.meta?.changes || 0) !== 1) {
      return json({ error: "work_assignment_changed_retry", requestId }, 409, requestId);
    }
    return json({ data: { ...current, status: next.status }, requestId }, 200, requestId);
  } catch (error) {
    if (String(error?.message || "").includes("UNIQUE constraint failed")) {
      return json({ error: "another_active_work_assignment_exists", requestId }, 409, requestId);
    }
    console.error("[opoint] work assignment status change failed", { type: error?.name || "Error" });
    return json({ error: "work_assignment_status_change_failed", requestId }, 500, requestId);
  }
}


async function isAuthorizedBootstrapOwner(env, identity) {
  if (identity.emailVerified !== true || !identity.email) return false;
  const authorizedOwnerSubject = await resolveOpointSecret(env.OTYAPOINT_BOOTSTRAP_OWNER_ID);
  return Boolean(authorizedOwnerSubject && identity.userId === authorizedOwnerSubject);
}

async function createCompany(request, env, identity, body) {
  if (identity.emailVerified !== true || !identity.email) {
    return json({ error: "verified_account_email_required" }, 403);
  }
  // Opoint is a private, single-company installation. A verified OID account
  // alone must never be able to claim the first-owner role. The allowlisted
  // OID subject is provisioned separately in Cloudflare Secrets Store; missing
  // configuration fails closed.
  if (!await isAuthorizedBootstrapOwner(env, identity)) {
    return json({ error: "owner_bootstrap_not_authorized" }, 403);
  }
  const displayName = normalizeCompanyName(body.displayName);
  const legalName = clean(body.legalName, 180) || null;
  const branchName = clean(body.branchName || "Main branch", 100) || "Main branch";
  // Production is an installation for Otya Core Limited, not a SaaS company registry.
  if (env.ENVIRONMENT === "production" &&
      (body.displayName !== "Otya Core Limited" || body.legalName !== "Otya Core Limited")) {
    return json({ error: "company_identity_mismatch" }, 400);
  }
  const idempotencyKey = request.headers.get("idempotency-key") || "";
  if (displayName.length < 2) return json({ error: "company_name_required" }, 400);
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) return json({ error: "idempotency_key_required" }, 400);
  const ownerName = clean(body.ownerName, 120) || identity.email?.split("@")[0] || "Owner";
  const fingerprint = await sha256(JSON.stringify({ displayName, legalName, branchName, ownerName }));
  const prior = await env.DB.prepare(
    "SELECT request_fingerprint, response_body_json FROM company_creation_requests WHERE identity_subject = ?1 AND idempotency_key = ?2 LIMIT 1"
  ).bind(identity.userId, idempotencyKey).first();
  if (prior) {
    if (prior.request_fingerprint !== fingerprint) return json({ error: "idempotency_key_reused_with_different_request" }, 409);
    try { return json({ data: JSON.parse(prior.response_body_json), idempotentReplay: true }, 200); }
    catch { return json({ error: "idempotency_record_corrupt" }, 500); }
  }

  const existingCompany = await env.DB.prepare("SELECT id FROM companies LIMIT 1").first();
  if (existingCompany) return json({ error: "company_already_provisioned" }, 409);

  const companyId = crypto.randomUUID();
  const branchId = crypto.randomUUID();
  const ownerMembershipId = crypto.randomUUID();
  const inventoryId = crypto.randomUUID();
  const cashAccountId = crypto.randomUUID();
  const slug = normalizeSlug(displayName) + "-" + companyId.slice(0, 6);
  const accounts = [
    ["1000", "Cash on hand", "ASSET", "DEBIT"],
    ["1100", "Bank", "ASSET", "DEBIT"],
    ["1200", "Inventory", "ASSET", "DEBIT"],
    ["1300", "Accounts receivable", "ASSET", "DEBIT"],
    ["2000", "Tax payable", "LIABILITY", "CREDIT"],
    ["3000", "Owner equity", "EQUITY", "CREDIT"],
    ["4000", "Sales revenue", "INCOME", "CREDIT"],
    ["5000", "Cost of goods sold", "EXPENSE", "DEBIT"],
    ["5100", "Sales discounts", "EXPENSE", "DEBIT"],
  ];
  const ledgerIds = accounts.map(() => crypto.randomUUID());
  const cashLedgerId = ledgerIds[0];
  const responseData = {
    company: { id: companyId, slug, displayName, legalName, status: "SETUP", currency: "UGX", countryCode: "UG" },
    branch: { id: branchId, code: "MAIN", name: branchName },
    membership: { id: ownerMembershipId, role: "OWNER", status: "ACTIVE" },
  };
  const statements = [
    env.DB.prepare("INSERT INTO companies (id,slug,display_name,legal_name,country_code,default_currency,timezone,status) VALUES (?1,?2,?3,?4,'UG','UGX','Africa/Kampala','SETUP')").bind(companyId, slug, displayName, legalName),
    env.DB.prepare("INSERT INTO branches (id,company_id,branch_code,name,country_code,timezone,status,is_primary) VALUES (?1,?2,'MAIN',?3,'UG','Africa/Kampala','ACTIVE',1)").bind(branchId, companyId, branchName),
    env.DB.prepare("INSERT INTO staff_memberships (id,company_id,branch_id,identity_subject,display_name,email,role_key,status,created_by) VALUES (?1,?2,?3,?4,?5,?6,'OWNER','ACTIVE',?4)").bind(ownerMembershipId, companyId, branchId, identity.userId, ownerName, identity.email),
    env.DB.prepare("INSERT INTO inventory_locations (id,company_id,branch_id,code,name,status) VALUES (?1,?2,?3,'MAIN','Main stock location','ACTIVE')").bind(inventoryId, companyId, branchId),
    ...accounts.map((account, index) => env.DB.prepare("INSERT INTO ledger_accounts (id,company_id,account_code,name,account_type,normal_balance,is_system,status) VALUES (?1,?2,?3,?4,?5,?6,1,'ACTIVE')").bind(ledgerIds[index], companyId, account[0], account[1], account[2], account[3])),
    env.DB.prepare("INSERT INTO cash_accounts (id,company_id,branch_id,ledger_account_id,account_type,provider_code,account_code,display_name,currency,status) VALUES (?1,?2,?3,?4,'CASH_DRAWER',NULL,'CASH-MAIN','Main cash drawer','UGX','ACTIVE')").bind(cashAccountId, companyId, branchId, cashLedgerId),
    env.DB.prepare("INSERT INTO audit_events (id,company_id,actor_id,action,entity_type,entity_id,request_id,after_state_json) VALUES (?1,?2,?3,'COMPANY_CREATED','COMPANY',?2,?4,?5)").bind(crypto.randomUUID(), companyId, identity.userId, request.headers.get("cf-ray") || crypto.randomUUID(), JSON.stringify({ slug, branchId, ownerMembershipId })),
    env.DB.prepare("INSERT INTO company_creation_requests (id,identity_subject,idempotency_key,request_fingerprint,company_id,response_body_json) VALUES (?1,?2,?3,?4,?5,?6)").bind(crypto.randomUUID(), identity.userId, idempotencyKey, fingerprint, companyId, JSON.stringify(responseData)),
  ];
  try {
    await env.DB.batch(statements);
    return json({ data: responseData }, 201);
  } catch (error) {
    const message = String(error?.message || "");
    if (message.includes("UNIQUE constraint failed")) {
      const duplicate = await env.DB.prepare(
        "SELECT request_fingerprint, response_body_json FROM company_creation_requests WHERE identity_subject = ?1 AND idempotency_key = ?2 LIMIT 1"
      ).bind(identity.userId, idempotencyKey).first();
      if (duplicate?.request_fingerprint === fingerprint) {
        return json({ data: JSON.parse(duplicate.response_body_json), idempotentReplay: true }, 200);
      }
      return json({ error: "company_conflict_or_duplicate_request" }, 409);
    }
    console.error("[opoint] company creation failed", { type: error?.name || "Error" });
    return json({ error: "company_creation_failed" }, 500);
  }
}

function normalizeBranchInput(body) {
  const branchCode = clean(body?.branchCode, 16).toUpperCase();
  const name = clean(body?.name, 100);
  const address = clean(body?.address, 240) || null;
  const district = clean(body?.district, 80) || null;
  const townCouncil = clean(body?.townCouncil, 80) || null;
  const locationLabel = clean(body?.locationLabel, 100) || null;
  const publicPhone = clean(body?.publicPhone, 32) || null;
  const timezone = clean(body?.timezone || "Africa/Kampala", 64);
  const reason = clean(body?.reason, 300);
  if (!/^[A-Z0-9][A-Z0-9_-]{1,15}$/.test(branchCode)) return { error: "invalid_branch_code" };
  if (name.length < 2) return { error: "branch_name_required" };
  if (publicPhone && !/^\+?[0-9(). -]{7,32}$/.test(publicPhone)) return { error: "invalid_public_phone" };
  if (reason.length < 4) return { error: "reason_required" };
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(new Date());
  } catch {
    return { error: "invalid_branch_timezone" };
  }
  return { value: { branchCode, name, address, district, townCouncil, locationLabel, publicPhone, timezone, reason } };
}

async function createBranch(request, env, identity, membership, body, requestId) {
  if (!["OWNER", "ADMIN"].includes(membership.role_key)) {
    return json({ error: "owner_or_admin_required", requestId }, 403, requestId);
  }
  const normalized = normalizeBranchInput(body);
  if (normalized.error) return json({ error: normalized.error, requestId }, 400, requestId);
  const input = normalized.value;
  const idempotencyKey = request.headers.get("idempotency-key") || "";
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
    return json({ error: "idempotency_key_required", requestId }, 400, requestId);
  }
  const fingerprint = await sha256(JSON.stringify(input));
  const prior = await env.DB.prepare(
    "SELECT request_fingerprint,response_status,response_body_json FROM idempotency_records WHERE company_id=?1 AND operation_scope='BRANCH_CREATE' AND idempotency_key=?2 LIMIT 1"
  ).bind(membership.company_id, idempotencyKey).first();
  if (prior) {
    if (prior.request_fingerprint !== fingerprint) {
      return json({ error: "idempotency_key_reused_with_different_request", requestId }, 409, requestId);
    }
    try {
      return json({ ...JSON.parse(prior.response_body_json), idempotentReplay: true, requestId },
        Number(prior.response_status) || 201, requestId);
    } catch {
      return json({ error: "idempotency_record_corrupt", requestId }, 500, requestId);
    }
  }

  const existingPrimary = await env.DB.prepare(
    "SELECT id FROM branches WHERE company_id=?1 AND status='ACTIVE' AND is_primary=1 LIMIT 1"
  ).bind(membership.company_id).first();
  const isPrimary = !existingPrimary;
  const branchId = crypto.randomUUID();
  const inventoryLocationId = crypto.randomUUID();
  const retailLedgerId = crypto.randomUUID();
  const agencyLedgerId = crypto.randomUUID();
  const retailCashAccountId = crypto.randomUUID();
  const agencyCashAccountId = crypto.randomUUID();
  const inventoryCode = "BR-" + input.branchCode + "-MAIN";
  const retailLedgerCode = "1000-" + input.branchCode + "-RET";
  const agencyLedgerCode = "1000-" + input.branchCode + "-AGY";
  const retailCashCode = "CASH-" + input.branchCode + "-RET";
  const agencyCashCode = "CASH-" + input.branchCode + "-AGY";
  const data = {
    branch: {
      id: branchId, branchCode: input.branchCode, name: input.name,
      address: input.address, district: input.district, townCouncil: input.townCouncil,
      locationLabel: input.locationLabel, publicPhone: input.publicPhone,
      countryCode: "UG", timezone: input.timezone, status: "ACTIVE", isPrimary: isPrimary,
    },
    inventoryLocation: {
      id: inventoryLocationId, code: inventoryCode, name: input.name + " main stock",
    },
    cashDrawers: [
      { id: retailCashAccountId, accountCode: retailCashCode, name: input.name + " retail cash drawer", workArea: "RETAIL" },
      { id: agencyCashAccountId, accountCode: agencyCashCode, name: input.name + " agency cash drawer", workArea: "MOBILE_MONEY" },
    ],
  };
  const responseBody = { data };
  const statements = [
    env.DB.prepare(
      "INSERT INTO branches (id,company_id,branch_code,name,address,district,town_council,location_label,public_phone,country_code,timezone,status,is_primary) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,'UG',?10,'ACTIVE',?11)"
    ).bind(branchId, membership.company_id, input.branchCode, input.name, input.address,
      input.district, input.townCouncil, input.locationLabel, input.publicPhone, input.timezone, isPrimary ? 1 : 0),
    env.DB.prepare(
      "INSERT INTO inventory_locations (id,company_id,branch_id,code,name,status) VALUES (?1,?2,?3,?4,?5,'ACTIVE')"
    ).bind(inventoryLocationId, membership.company_id, branchId, inventoryCode, data.inventoryLocation.name),
    env.DB.prepare(
      "INSERT INTO ledger_accounts (id,company_id,account_code,name,account_type,normal_balance,currency,is_system,status) VALUES (?1,?2,?3,?4,'ASSET','DEBIT','UGX',1,'ACTIVE')"
    ).bind(retailLedgerId, membership.company_id, retailLedgerCode, data.cashDrawers[0].name),
    env.DB.prepare(
      "INSERT INTO ledger_accounts (id,company_id,account_code,name,account_type,normal_balance,currency,is_system,status) VALUES (?1,?2,?3,?4,'ASSET','DEBIT','UGX',1,'ACTIVE')"
    ).bind(agencyLedgerId, membership.company_id, agencyLedgerCode, data.cashDrawers[1].name),
    env.DB.prepare(
      "INSERT INTO cash_accounts (id,company_id,branch_id,ledger_account_id,account_type,provider_code,account_code,display_name,currency,status,work_area) VALUES (?1,?2,?3,?4,'CASH_DRAWER',NULL,?5,?6,'UGX','ACTIVE','RETAIL')"
    ).bind(retailCashAccountId, membership.company_id, branchId, retailLedgerId, retailCashCode, data.cashDrawers[0].name),
    env.DB.prepare(
      "INSERT INTO cash_accounts (id,company_id,branch_id,ledger_account_id,account_type,provider_code,account_code,display_name,currency,status,work_area) VALUES (?1,?2,?3,?4,'CASH_DRAWER',NULL,?5,?6,'UGX','ACTIVE','MOBILE_MONEY')"
    ).bind(agencyCashAccountId, membership.company_id, branchId, agencyLedgerId, agencyCashCode, data.cashDrawers[1].name),
    env.DB.prepare(
      "INSERT INTO audit_events (id,company_id,actor_id,action,entity_type,entity_id,reason,request_id,before_state_json,after_state_json) VALUES (?1,?2,?3,'BRANCH_CREATED','BRANCH',?4,?5,?6,NULL,?7)"
    ).bind(crypto.randomUUID(), membership.company_id, identity.userId, branchId, input.reason, requestId, JSON.stringify(data)),
    env.DB.prepare(
      "INSERT INTO idempotency_records (id,company_id,operation_scope,idempotency_key,request_fingerprint,response_status,response_body_json,resource_type,resource_id) VALUES (?1,?2,'BRANCH_CREATE',?3,?4,201,?5,'BRANCH',?6)"
    ).bind(crypto.randomUUID(), membership.company_id, idempotencyKey, fingerprint, JSON.stringify(responseBody), branchId),
  ];
  try {
    await env.DB.batch(statements);
    return json({ ...responseBody, requestId }, 201, requestId);
  } catch (error) {
    const message = String(error?.message || "");
    if (message.includes("UNIQUE constraint failed")) {
      const duplicate = await env.DB.prepare(
        "SELECT request_fingerprint,response_status,response_body_json FROM idempotency_records WHERE company_id=?1 AND operation_scope='BRANCH_CREATE' AND idempotency_key=?2 LIMIT 1"
      ).bind(membership.company_id, idempotencyKey).first();
      if (duplicate?.request_fingerprint === fingerprint) {
        try {
          return json({ ...JSON.parse(duplicate.response_body_json), idempotentReplay: true, requestId },
            Number(duplicate.response_status) || 201, requestId);
        } catch {}
      }
      return json({ error: "branch_code_or_primary_branch_conflict", requestId }, 409, requestId);
    }
    console.error("[opoint] branch creation failed", { type: error?.name || "Error" });
    return json({ error: "branch_creation_failed", requestId }, 500, requestId);
  }
}

async function handle(request, env) {
  const url = new URL(request.url);
  const requestId = request.headers.get("cf-ray") || crypto.randomUUID();

  if (request.method === "GET" && url.pathname === "/health") {
    try {
      const [objects, migrations] = await Promise.all([
        env.DB.prepare("SELECT name, type FROM sqlite_master WHERE type IN ('table','index','trigger','view') AND name NOT LIKE 'sqlite_%'").all(),
        env.DB.prepare("SELECT version FROM opoint_schema_migrations ORDER BY version").all(),
      ]);
      const names = new Set((objects.results || []).map(row => row.name));
      const migrationNames = new Set((migrations.results || []).map(row => row.version));
      const missingTables = REQUIRED_TABLES.filter(name => !names.has(name));
      const missingGuards = REQUIRED_GUARDS.filter(name => !names.has(name));
      const missingIndexes = REQUIRED_INDEXES.filter(name => !names.has(name));
      const requiredMigrations = ["0001_opoint_core", "0002_operational_hardening", "0003_financial_integrity_guards", "0004_staff_work_assignments", "0005_enterprise_automation", "0006_message_capture_and_receipts", "0007_provider_operator_access", "0008_staff_invitations", "0009_cash_session_lifecycle", "0010_provider_float_integrity", "0011_single_company_guard", "0012_branch_operations_metadata", "0013_company_governance_compliance", "0014_journal_branch_scope", "0015_reconciliation_null_provider_scope", "0016_customer_receipt_owners", "0017_operations_control_events", "0018_retail_handover", "0019_retail_pickups_and_serial_units", "0020_retail_returns_transfers"];
      const missingMigrations = requiredMigrations.filter(name => !migrationNames.has(name));
      const ready = missingTables.length === 0 && missingGuards.length === 0 && missingIndexes.length === 0 && missingMigrations.length === 0;
      return json({ service: "Opoint", status: ready ? "ready" : "schema_not_ready", schemaReady: ready, requestId }, ready ? 200 : 503, requestId);
    } catch {
      return json({ service: "Opoint", status: "database_unavailable", requestId }, 503, requestId);
    }
  }

  if (request.method === "GET" && url.pathname === "/v1/capabilities") {
    return json({
      product: "Opoint",
      paymentsEnabled: false,
      providerExecutionEnabled: false,
      aiAssistantEnabled: false,
      phoneVerificationEnabled: env.PHONE_VERIFICATION_ENABLED === "true",
      salesPostingEnabled: true,
      automaticCustomerReceiptsEnabled: env.CLIENT_AUTOMATIC_RECEIPTS_ENABLED === "true",
      journalPostingEnabled: true,
      cashMovementEnabled: true,
      openingStockEnabled: true,
      agencyOperationsEnabled: false,
      billPaymentsEnabled: false,
      airtimeAndDataEnabled: false,
      efrisSubmissionEnabled: false,
      notice: "Retail product payment collection is disabled pending acceptance. Agency deposits, withdrawals, airtime and bills are performed on physical SIM/provider channels outside Atlas.",
      requestId,
    }, 200, requestId);
  }

  // Physical SIM agency transactions are external to Atlas. Fail closed even
  // when provider flags are accidentally enabled. Keep the two exact historical
  // GET endpoints subject to their existing identity, branch and role checks.
  if (/^\/v1\/(?:billers|agency|payment-intents)(?:\/|$)/.test(url.pathname) &&
      !(request.method === "GET" && ["/v1/agency/operations", "/v1/payment-intents"].includes(url.pathname))) {
    return json({ error: "not_found", requestId }, 404, requestId);
  }

  if (request.method === "OPTIONS") return json({ error: "method_not_allowed", requestId }, 405, requestId);

  const verified = await verifyIdentity(request, env);
  if (verified.response) return verified.response;
  const identity = verified.identity;
  if (url.pathname === '/v1/client/receipts') return handleCustomerReceiptHistory(request,env,identity,requestId);

  const myProviderOperatorAssignments = await handleMyProviderOperatorAssignments(request, env, identity, requestId);
  if (myProviderOperatorAssignments) return myProviderOperatorAssignments;

  const invitationAcceptanceResponse = await handleStaffInvitationAcceptance(request, env, identity, url, requestId);
  if (invitationAcceptanceResponse) return invitationAcceptanceResponse;

  if (request.method === "GET" && url.pathname === "/v1/me") {
    const memberships = await companyMemberships(env, identity.userId);
    // A normal OID account never receives a company setup action. The API
    // keeps the authoritative creation guard; this is only an eligibility hint.
    let ownerBootstrapAllowed = false;
    if (memberships.length === 0 && await isAuthorizedBootstrapOwner(env, identity)) {
      ownerBootstrapAllowed = !(await env.DB.prepare("SELECT id FROM companies LIMIT 1").first());
    }
    return json({ data: { userId: identity.userId, email: identity.email, memberships, ownerBootstrapAllowed }, requestId }, 200, requestId);
  }

  if (request.method === "GET" && url.pathname === "/v1/me/pending-memberships") {
    const rows = await env.DB.prepare(
      "SELECT sm.id AS membership_id,sm.company_id,c.display_name AS company_name,c.slug AS company_slug,sm.display_name,sm.email,sm.role_key,sm.status,sm.created_at FROM staff_memberships sm JOIN companies c ON c.id=sm.company_id WHERE sm.identity_subject=?1 AND sm.status='PENDING' AND c.status IN ('SETUP','ACTIVE') ORDER BY sm.created_at DESC LIMIT 50"
    ).bind(identity.userId).all();
    return json({ data: rows.results || [], requestId }, 200, requestId);
  }

  if (request.method === "GET" && url.pathname === "/v1/me/work-assignments") {
    const rows = await env.DB.prepare(
      "SELECT a.id,a.company_id,c.display_name AS company_name,a.branch_id,b.name AS branch_name,a.work_area,a.duty_role,a.status,a.created_at,a.updated_at FROM staff_work_assignments a JOIN staff_memberships sm ON sm.company_id=a.company_id AND sm.id=a.staff_membership_id JOIN companies c ON c.id=a.company_id JOIN branches b ON b.company_id=a.company_id AND b.id=a.branch_id WHERE sm.identity_subject=?1 AND sm.status='ACTIVE' AND a.status='ACTIVE' AND b.status='ACTIVE' ORDER BY c.display_name,b.name,a.work_area LIMIT 100"
    ).bind(identity.userId).all();
    return json({ data: rows.results || [], requestId }, 200, requestId);
  }

  if (request.method === "POST" && url.pathname === "/v1/companies") {
    const parsed = await readJson(request);
    if (parsed.error) return json({ error: parsed.error, requestId }, parsed.status, requestId);
    return createCompany(request, env, identity, parsed.value);
  }

  const companyScope = exactScope(request, url.searchParams, "companyId", "x-company-id");
  const branchScope = exactScope(request, url.searchParams, "branchId", "x-branch-id");
  if (companyScope.error || branchScope.error)
    return json({ error: companyScope.error || branchScope.error, requestId }, 400, requestId);
  const companyId = companyScope.value;
  const membership = await requireMembership(env, identity.userId, companyId);
  if (!membership) return json({ error: "company_access_denied", requestId }, 403, requestId);
  const phoneVerificationResponse = await handleOpointPhoneVerification(request, env, membership, url, requestId);
  if (phoneVerificationResponse) return phoneVerificationResponse;
  const staffInvitationResponse = await handleStaffInvitationManagement(request, env, identity, membership, url, requestId);
  if (staffInvitationResponse) return staffInvitationResponse;
  const staffMembershipStatusResponse = await handleStaffMembershipStatusManagement(request, env, identity, membership, url, requestId);
  if (staffMembershipStatusResponse) return staffMembershipStatusResponse;
  const providerOperatorResponse = await handleProviderOperatorRoutes(request, env, identity, membership, url, requestId);
  if (providerOperatorResponse) return providerOperatorResponse;
  const assignmentResponse = await handleWorkAssignmentRoutes(request, env, identity, membership, url, requestId);
  if (assignmentResponse) return assignmentResponse;
  const hrResponse = await handleHrRoutes(request, env, identity, membership, url, requestId);
  if (hrResponse) return hrResponse;
  const governanceResponse = await handleGovernanceRoutes(request, env, identity, membership, url, requestId);
  if (governanceResponse) return governanceResponse;

  // SETUP companies may finish identity, workforce, branch and governance
  // configuration, but operational writes stay locked until the Owner activates
  // the company through the audited governance readiness gate.
  if (membership.company_status !== "ACTIVE"
    && ["POST", "PUT", "PATCH", "DELETE"].includes(request.method)
    && url.pathname !== "/v1/branches") {
    return json({
      error: "company_setup_incomplete",
      companyStatus: membership.company_status,
      requestId,
    }, 423, requestId);
  }

  const financeResponse = await handleFinanceRoutes(request, env, identity, membership, url, requestId);
  if (financeResponse) return financeResponse;

  const privileged = canManageWorkAssignments(membership.role_key);
  // Workforce directory: management-only. Return business contact and employment metadata,
  // never identity documents, private KYC data, provider PINs, or device secrets.
  if (request.method === "GET" && url.pathname === "/v1/staff") {
    if (!canManageWorkAssignments(membership.role_key)) {
      return json({ error: "staff_directory_forbidden", requestId }, 403, requestId);
    }
    const branchId = clean(url.searchParams.get("branchId"), 80) || null;
    if (branchId) {
      const branch = await env.DB.prepare(
        "SELECT id FROM branches WHERE company_id=?1 AND id=?2 AND status='ACTIVE' LIMIT 1"
      ).bind(companyId, branchId).first();
      if (!branch) return json({ error: "active_branch_required", requestId }, 404, requestId);
    }
    const rows = await env.DB.prepare(
      "SELECT sm.id AS membership_id,sm.display_name,sm.email,sm.role_key,sm.status AS membership_status,COALESCE(ea.branch_id,sm.branch_id) AS branch_id,b.name AS branch_name,ep.id AS employee_profile_id,ep.employee_number,ep.employment_type,ep.employment_status,ep.hire_date,ep.end_date,jp.title AS position_title,d.name AS department_name FROM staff_memberships sm LEFT JOIN employee_profiles ep ON ep.company_id=sm.company_id AND ep.staff_membership_id=sm.id LEFT JOIN employee_assignments ea ON ea.id=(SELECT ea2.id FROM employee_assignments ea2 WHERE ea2.company_id=sm.company_id AND ea2.employee_profile_id=ep.id AND ea2.status='ACTIVE' AND datetime(ea2.starts_at)<=CURRENT_TIMESTAMP AND (ea2.ends_at IS NULL OR datetime(ea2.ends_at)>CURRENT_TIMESTAMP) ORDER BY CASE WHEN ea2.assignment_type='PRIMARY' THEN 0 ELSE 1 END,ea2.starts_at DESC LIMIT 1) LEFT JOIN branches b ON b.company_id=sm.company_id AND b.id=COALESCE(ea.branch_id,sm.branch_id) LEFT JOIN job_positions jp ON jp.company_id=ea.company_id AND jp.id=ea.position_id LEFT JOIN departments d ON d.company_id=ea.company_id AND d.id=ea.department_id WHERE sm.company_id=?1 AND (?2 IS NULL OR COALESCE(ea.branch_id,sm.branch_id)=?2) ORDER BY CASE sm.status WHEN 'ACTIVE' THEN 0 WHEN 'PENDING' THEN 1 ELSE 2 END,sm.display_name LIMIT 250"
    ).bind(companyId, branchId).all();
    return json({ data: rows.results || [], requestId }, 200, requestId);
  }

  // Branch discovery is company-scoped for privileged members and restricted
  // to the employee's default/explicitly assigned branches for everyone else.
  if (request.method === "POST" && url.pathname === "/v1/branches") {
    const parsed = await readJson(request, 8_192);
    if (parsed.error) return json({ error: parsed.error, requestId }, parsed.status, requestId);
    return createBranch(request, env, identity, membership, parsed.value, requestId);
  }

  if (request.method === "GET" && url.pathname === "/v1/branches") {
    const rows = privileged
      ? await env.DB.prepare(
        "SELECT id,branch_code,name,district,town_council,location_label,public_phone,status,is_primary FROM branches WHERE company_id=?1 AND status='ACTIVE' ORDER BY is_primary DESC,name LIMIT 100"
      ).bind(companyId).all()
      : await env.DB.prepare(
        "SELECT b.id,b.branch_code,b.name,b.district,b.town_council,b.location_label,b.public_phone,b.status,b.is_primary FROM branches b WHERE b.company_id=?1 AND b.status='ACTIVE' AND (b.id=?2 OR EXISTS (SELECT 1 FROM staff_work_assignments a WHERE a.company_id=b.company_id AND a.branch_id=b.id AND a.staff_membership_id=?3 AND a.status='ACTIVE')) ORDER BY b.is_primary DESC,b.name LIMIT 100"
      ).bind(companyId, membership.branch_id, membership.membership_id).all();
    return json({ data: rows.results || [], requestId }, 200, requestId);
  }

  const requestedBranchId = branchScope.value;
  if (!privileged && membership.branch_id && requestedBranchId && membership.branch_id !== requestedBranchId) {
    return json({ error: "branch_access_denied", requestId }, 403, requestId);
  }
  const scopedBranchId = privileged ? requestedBranchId : (membership.branch_id || requestedBranchId);
  if (requestedBranchId) {
    const branch = await env.DB.prepare(
      "SELECT id FROM branches WHERE company_id=?1 AND id=?2 AND status='ACTIVE' LIMIT 1"
    ).bind(companyId, requestedBranchId).first();
    if (!branch) return json({ error: "active_branch_required", requestId }, 403, requestId);
  }
  const requireArea = async workArea => {
    const result = await requireWorkAreaAssignment(env, membership, scopedBranchId, workArea);
    return result.ok ? result : { ...result, response: json({ error: result.error, requestId }, result.status, requestId) };
  };

  const retailWriteResponse = await handleRetailWriteRoutes(request, env, identity, membership, {
    companyId, scopedBranchId, privileged, requireArea, requestId,
  });
  if (retailWriteResponse) return retailWriteResponse;

  const cashAreaMatch = url.pathname.match(/^\/v1\/cash\/accounts\/([A-Za-z0-9._:-]{1,80})\/work-area$/);
  if (request.method === "POST" && cashAreaMatch) {
    if (!privileged) return json({ error: "owner_or_admin_required", requestId }, 403, requestId);
    const accountId = decodeURIComponent(cashAreaMatch[1]);
    const parsed = await readJson(request);
    if (parsed.error) return json({ error: parsed.error, requestId }, parsed.status, requestId);
    const requestedWorkArea = clean(parsed.value.workArea, 24).toUpperCase();
    const reason = clean(parsed.value.reason, 300);
    if (!WORK_AREAS.includes(requestedWorkArea)) return json({ error: "invalid_work_area", requestId }, 400, requestId);
    if (reason.length < 4) return json({ error: "reason_required", requestId }, 400, requestId);
    const account = await env.DB.prepare(
      "SELECT id,branch_id,account_type,provider_code,work_area FROM cash_accounts WHERE company_id=?1 AND id=?2 LIMIT 1"
    ).bind(companyId, accountId).first();
    if (!account) return json({ error: "cash_account_not_found", requestId }, 404, requestId);
    if (account.work_area === requestedWorkArea) {
      return json({ data: account, idempotentReplay: true, requestId }, 200, requestId);
    }
    const providerFloat = ["MOBILE_MONEY","PROVIDER_FLOAT"].includes(account.account_type)
      || ["MTN_MOMO","AIRTEL_MONEY"].includes(account.provider_code);
    if (providerFloat && requestedWorkArea !== "MOBILE_MONEY") {
      return json({ error: "provider_float_must_remain_mobile_money", requestId }, 409, requestId);
    }
    const changed = await env.DB.batch([
      env.DB.prepare(
        "UPDATE cash_accounts SET work_area=?1,updated_at=CURRENT_TIMESTAMP WHERE company_id=?2 AND id=?3 AND work_area=?4"
      ).bind(requestedWorkArea, companyId, accountId, account.work_area),
      env.DB.prepare(
        "INSERT INTO audit_events (id,company_id,actor_id,action,entity_type,entity_id,reason,request_id,before_state_json,after_state_json) SELECT ?1,?2,?3,'CASH_ACCOUNT_WORK_AREA_CHANGED','CASH_ACCOUNT',?4,?5,?6,?7,?8 WHERE changes()=1"
      ).bind(crypto.randomUUID(), companyId, identity.userId, accountId, reason, requestId, JSON.stringify(account), JSON.stringify({ ...account, work_area: requestedWorkArea })),
    ]);
    if (Number(changed?.[0]?.meta?.changes || 0) !== 1) {
      return json({ error: "cash_account_changed_retry", requestId }, 409, requestId);
    }
    return json({
      data: { ...account, work_area: requestedWorkArea },
      notice: "Work-area classification changed; no balance or ledger entry was altered.",
      requestId,
    }, 200, requestId);
  }

  if (request.method === "GET" && url.pathname === "/v1/products") {
    const area = await requireArea("RETAIL");
    if (area.response) return area.response;
    const search = clean(url.searchParams.get("q"), 80);
    const like = "%" + search.replace(/[%_\\]/g, "") + "%";
    const result = await env.DB.prepare(
      "SELECT id,sku,barcode,name,description,unit_of_measure,cost_amount,selling_amount,currency,track_stock,reorder_level,status,created_at,updated_at FROM products WHERE company_id = ?1 AND (?2 = '%%' OR name LIKE ?2 OR sku LIKE ?2 OR barcode LIKE ?2) ORDER BY name LIMIT 100"
    ).bind(companyId, search ? like : "%%").all();
    const canSeeCost = ["OWNER","ADMIN","MANAGER","ACCOUNTANT","AUDITOR"].includes(membership.role_key);
    const data = (result.results || []).map(row => ({ ...row, cost_amount: canSeeCost ? row.cost_amount : null }));
    return json({ data, requestId }, 200, requestId);
  }

  if (request.method === "POST" && url.pathname === "/v1/products") {
    const area = await requireArea("RETAIL");
    if (area.response) return area.response;
    if (!["OWNER", "ADMIN", "MANAGER"].includes(membership.role_key)) return json({ error: "forbidden", requestId }, 403, requestId);
    if (!privileged && !["SUPERVISOR","APPROVER"].includes(area.assignment?.duty_role)) {
      return json({ error: "work_area_duty_role_insufficient", requestId }, 403, requestId);
    }
    const parsed = await readJson(request);
    if (parsed.error) return json({ error: parsed.error, requestId }, parsed.status, requestId);
    const normalized = parseProductInput(parsed.value);
    if (normalized.error) return json({ error: normalized.error, requestId }, 400, requestId);
    const input = normalized.value;
    const productId = crypto.randomUUID();
    try {
      await env.DB.batch([
        env.DB.prepare("INSERT INTO products (id,company_id,sku,name,unit_of_measure,cost_amount,selling_amount,currency,track_stock,status) VALUES (?1,?2,?3,?4,?5,?6,?7,'UGX',1,'ACTIVE')").bind(productId, companyId, input.sku, input.name, input.unitOfMeasure, input.costAmount, input.sellingAmount),
        env.DB.prepare("INSERT INTO audit_events (id,company_id,actor_id,action,entity_type,entity_id,request_id,after_state_json) VALUES (?1,?2,?3,'PRODUCT_CREATED','PRODUCT',?4,?5,?6)").bind(crypto.randomUUID(), companyId, identity.userId, productId, requestId, JSON.stringify({ sku: input.sku, name: input.name, sellingAmount: input.sellingAmount })),
      ]);
      return json({ data: { id: productId, ...input, currency: "UGX", status: "ACTIVE" }, requestId }, 201, requestId);
    } catch (error) {
      if (String(error?.message || "").includes("UNIQUE constraint failed")) return json({ error: "product_sku_already_exists", requestId }, 409, requestId);
      console.error("[opoint] product creation failed", { type: error?.name || "Error" });
      return json({ error: "product_creation_failed", requestId }, 500, requestId);
    }
  }

  if (request.method === "GET" && url.pathname === "/v1/overview") {
    if (!privileged) return json({ error: "owner_or_admin_required", requestId }, 403, requestId);
    const [products, sales] = await Promise.all([
      env.DB.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN status='ACTIVE' THEN 1 ELSE 0 END) AS active FROM products WHERE company_id=?1").bind(companyId).first(),
      env.DB.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN status='COMPLETED' THEN total_amount ELSE 0 END) AS completed_amount FROM sales WHERE company_id=?1").bind(companyId).first(),
    ]);
    return json({ data: { products: { total: products?.total || 0, active: products?.active || 0 }, sales: { total: sales?.total || 0, completedAmountUGX: sales?.completed_amount || 0 } }, requestId }, 200, requestId);
  }

  if (request.method === "GET" && url.pathname === "/v1/customers") {
    const area = await requireArea("RETAIL");
    if (area.response) return area.response;
    const search = clean(url.searchParams.get("q"), 80);
    const like = "%" + search.replace(/[%_\\]/g, "") + "%";
    const rows = await env.DB.prepare(
      "SELECT id,customer_ref,display_name,phone_e164,email,tax_identifier,status,created_at,updated_at FROM customers WHERE company_id=?1 AND status!='ARCHIVED' AND (?2='%%' OR display_name LIKE ?2 OR customer_ref LIKE ?2 OR phone_e164 LIKE ?2) ORDER BY display_name LIMIT 100"
    ).bind(companyId, search ? like : "%%").all();
    const canSeePersonalData = ["OWNER","ADMIN","ACCOUNTANT","AUDITOR"].includes(membership.role_key);
    const data = (rows.results || []).map(({ phone_e164, email, tax_identifier, ...row }) => ({
      ...row,
      phone: canSeePersonalData ? phone_e164 : maskPhone(phone_e164),
      email: canSeePersonalData ? email : maskEmail(email),
      taxIdentifier: canSeePersonalData ? tax_identifier : null,
    }));
    return json({ data, requestId }, 200, requestId);
  }

  if (request.method === "GET" && url.pathname === "/v1/suppliers") {
    const area = await requireArea("RETAIL");
    if (area.response) return area.response;
    if (!["OWNER","ADMIN","MANAGER","ACCOUNTANT","AUDITOR"].includes(membership.role_key)) return json({ error: "forbidden", requestId }, 403, requestId);
    const search = clean(url.searchParams.get("q"), 80);
    const like = "%" + search.replace(/[%_\\]/g, "") + "%";
    const rows = await env.DB.prepare(
      "SELECT id,supplier_ref,display_name,phone_e164,email,status,created_at,updated_at FROM suppliers WHERE company_id=?1 AND status!='ARCHIVED' AND (?2='%%' OR display_name LIKE ?2 OR supplier_ref LIKE ?2 OR phone_e164 LIKE ?2) ORDER BY display_name LIMIT 100"
    ).bind(companyId, search ? like : "%%").all();
    return json({ data: rows.results || [], requestId }, 200, requestId);
  }

  if (request.method === "GET" && url.pathname === "/v1/categories") {
    const area = await requireArea("RETAIL");
    if (area.response) return area.response;
    const rows = await env.DB.prepare(
      "SELECT id,name,parent_id,created_at FROM product_categories WHERE company_id=?1 ORDER BY name LIMIT 200"
    ).bind(companyId).all();
    return json({ data: rows.results || [], requestId }, 200, requestId);
  }

  if (request.method === "GET" && url.pathname === "/v1/retail/stock-options") {
    if(!privileged)return json({error:"owner_or_admin_required",requestId},403,requestId);
    const rows=await env.DB.prepare(`SELECT p.id AS product_id,p.sku,p.name,l.id AS location_id,l.branch_id,b.name AS branch_name,l.name AS location_name,CASE WHEN l.code IN ('MAIN','BR-'||b.branch_code||'-MAIN') THEN 1 ELSE 0 END AS serial_registration_allowed,
      COALESCE(SUM(m.quantity_delta),0) AS quantity_on_hand,
      EXISTS(SELECT 1 FROM retail_serial_units u WHERE u.company_id=p.company_id AND u.product_id=p.id) AS serial_required
      FROM products p JOIN inventory_locations l ON l.company_id=p.company_id AND l.status='ACTIVE'
      JOIN branches b ON b.company_id=l.company_id AND b.id=l.branch_id AND b.status='ACTIVE'
      LEFT JOIN stock_movements m ON m.company_id=p.company_id AND m.product_id=p.id AND m.location_id=l.id
      WHERE p.company_id=?1 AND p.status='ACTIVE' AND p.track_stock=1
      GROUP BY p.id,l.id ORDER BY p.name,b.name,l.name LIMIT 500`).bind(companyId).all();
    return json({data:rows.results||[],requestId},200,requestId);
  }

  if (request.method === "GET" && url.pathname === "/v1/stock") {
    const area = await requireArea("RETAIL");
    if (area.response) return area.response;
    const rows = await env.DB.prepare(
      "SELECT p.id AS product_id,p.sku,p.name,p.unit_of_measure,p.reorder_level,p.status AS product_status,l.id AS location_id,l.code AS location_code,l.name AS location_name,COALESCE(SUM(sm.quantity_delta),0) AS quantity_on_hand FROM products p JOIN inventory_locations l ON l.company_id=p.company_id LEFT JOIN stock_movements sm ON sm.company_id=p.company_id AND sm.product_id=p.id AND sm.location_id=l.id WHERE p.company_id=?1 AND (?2 IS NULL OR l.branch_id=?2) GROUP BY p.id,l.id ORDER BY p.name,l.name LIMIT 500"
    ).bind(companyId, scopedBranchId).all();
    return json({ data: rows.results || [], requestId }, 200, requestId);
  }

  // Exact receipt lookup: never expose customer contacts or wholesale cost.
  if (request.method === "GET" && url.pathname === "/v1/retail/purchase-lookup") {
    const area = await requireArea("RETAIL");
    if (area.response) return area.response;
    if (!scopedBranchId) return json({ error: "branch_selection_required", requestId }, 400, requestId);
    const reference = normalizePurchaseReference(url.searchParams.get("receipt"));
    if (!reference || url.searchParams.getAll("receipt").length !== 1) return json({ error: "invalid_receipt", requestId }, 400, requestId);
    const row = await env.DB.prepare(PURCHASE_LOOKUP_SQL).bind(companyId, scopedBranchId, reference).first();
    if (!row) return json({ error: "purchase_not_found", requestId }, 404, requestId);
    const purchase=projectPurchaseLookup(row);
    const pickupAllowed=purchase.cashReceiptPrintable && ["NOT_RECORDED","PARTIAL"].includes(purchase.pickupStatus) &&
      membership.company_status==="ACTIVE" && ["OWNER","ADMIN","MANAGER","CASHIER"].includes(membership.role_key) &&
      (privileged || canPerformWorkAreaWrite(area.assignment,["OPERATOR","SUPERVISOR","APPROVER"]));
    const returnAllowed=membership.company_status==="ACTIVE" && ["OWNER","ADMIN","MANAGER","CASHIER"].includes(membership.role_key) &&
      (privileged || canPerformWorkAreaWrite(area.assignment,["OPERATOR","SUPERVISOR","APPROVER"])) &&
      ["COMPLETED","PARTIALLY_REFUNDED","REFUNDED"].includes(purchase.saleStatus) && purchase.returnItems.some(x=>x.remaining>0);
    return json({ data: {...purchase,pickupAllowed,returnAllowed}, requestId }, 200, requestId);
  }

  if (request.method === "GET" && url.pathname === "/v1/sales") {
    const area = await requireArea("RETAIL");
    if (area.response) return area.response;
    const rows = await env.DB.prepare(
      "SELECT s.id,s.receipt_number,s.status,s.subtotal_amount,s.discount_amount,s.tax_amount,s.total_amount,s.cost_amount,s.created_at,s.completed_at,c.display_name AS customer_name FROM sales s LEFT JOIN customers c ON c.company_id=s.company_id AND c.id=s.customer_id WHERE s.company_id=?1 AND (?2 IS NULL OR s.branch_id=?2) ORDER BY s.created_at DESC LIMIT 100"
    ).bind(companyId, scopedBranchId).all();
    return json({ data: (rows.results || []).map(row => projectRetailSaleHistory(row, membership.role_key)), requestId }, 200, requestId);
  }

  if (request.method === "GET" && url.pathname === "/v1/cash/accounts") {
    const requestedWorkArea = clean(url.searchParams.get("workArea"), 24).toUpperCase() || null;
    if (!privileged && !["RETAIL","MOBILE_MONEY"].includes(requestedWorkArea)) {
      return json({ error: "work_area_required", requestId }, 400, requestId);
    }
    if (requestedWorkArea && !["RETAIL","MOBILE_MONEY"].includes(requestedWorkArea)) {
      return json({ error: "invalid_work_area", requestId }, 400, requestId);
    }
    if (requestedWorkArea) {
      const area = await requireArea(requestedWorkArea);
      if (area.response) return area.response;
    }
    const rows = await env.DB.prepare(
      "SELECT a.id,a.branch_id,b.name AS branch_name,a.account_type,a.provider_code,a.account_code,a.display_name,a.currency,a.status,a.work_area FROM cash_accounts a JOIN branches b ON b.company_id=a.company_id AND b.id=a.branch_id WHERE a.company_id=?1 AND (?2 IS NULL OR a.branch_id=?2) AND (?3 IS NULL OR a.work_area=?3) ORDER BY b.name,a.display_name"
    ).bind(companyId, scopedBranchId, requestedWorkArea).all();
    return json({ data: rows.results || [], requestId }, 200, requestId);
  }

  if (request.method === "GET" && url.pathname === "/v1/cash/sessions") {
    const requestedWorkArea = clean(url.searchParams.get("workArea"), 24).toUpperCase() || null;
    if (!privileged && !["RETAIL","MOBILE_MONEY"].includes(requestedWorkArea)) {
      return json({ error: "work_area_required", requestId }, 400, requestId);
    }
    if (requestedWorkArea && !["RETAIL","MOBILE_MONEY"].includes(requestedWorkArea)) {
      return json({ error: "invalid_work_area", requestId }, 400, requestId);
    }
    if (requestedWorkArea) {
      const area = await requireArea(requestedWorkArea);
      if (area.response) return area.response;
    }
    const rows = await env.DB.prepare(
      "SELECT s.id,s.branch_id,b.name AS branch_name,s.cash_account_id,a.display_name AS cash_account_name,a.work_area,s.opened_by,s.closed_by,s.opening_amount,s.expected_closing_amount,s.counted_closing_amount,s.difference_amount,s.status,s.opened_at,s.closed_at FROM cash_sessions s JOIN cash_accounts a ON a.company_id=s.company_id AND a.id=s.cash_account_id JOIN branches b ON b.company_id=s.company_id AND b.id=s.branch_id WHERE s.company_id=?1 AND (?2 IS NULL OR s.branch_id=?2) AND (?3 IS NULL OR a.work_area=?3) ORDER BY s.opened_at DESC LIMIT 100"
    ).bind(companyId, scopedBranchId, requestedWorkArea).all();
    return json({ data: rows.results || [], requestId }, 200, requestId);
  }

  if (request.method === "GET" && url.pathname === "/v1/purchases") {
    const area = await requireArea("RETAIL");
    if (area.response) return area.response;
    if (!["OWNER","ADMIN","MANAGER","ACCOUNTANT","AUDITOR"].includes(membership.role_key)) return json({ error: "forbidden", requestId }, 403, requestId);
    const rows = await env.DB.prepare(
      "SELECT p.id,p.branch_id,p.order_number,p.status,p.currency,p.subtotal_amount,p.tax_amount,p.total_amount,p.created_at,s.display_name AS supplier_name FROM purchase_orders p JOIN suppliers s ON s.company_id=p.company_id AND s.id=p.supplier_id WHERE p.company_id=?1 AND (?2 IS NULL OR p.branch_id=?2) ORDER BY p.created_at DESC LIMIT 100"
    ).bind(companyId, scopedBranchId).all();
    return json({ data: rows.results || [], requestId }, 200, requestId);
  }

  if (request.method === "GET" && url.pathname === "/v1/expenses") {
    const area = await requireArea("RETAIL");
    if (area.response) return area.response;
    if (!["OWNER","ADMIN","MANAGER","ACCOUNTANT","AUDITOR"].includes(membership.role_key)) return json({ error: "forbidden", requestId }, 403, requestId);
    const rows = await env.DB.prepare(
      "SELECT id,branch_id,expense_reference,category_code,description,amount,currency,status,recorded_by,approved_by,created_at FROM business_expenses WHERE company_id=?1 AND (?2 IS NULL OR branch_id=?2) ORDER BY created_at DESC LIMIT 100"
    ).bind(companyId, scopedBranchId).all();
    return json({ data: rows.results || [], requestId }, 200, requestId);
  }

  if (request.method === "GET" && url.pathname === "/v1/reconciliation") {
    if (!["OWNER","ADMIN","MANAGER","ACCOUNTANT","AUDITOR"].includes(membership.role_key)) return json({ error: "forbidden", requestId }, 403, requestId);
    if (!privileged && !["ACCOUNTANT","AUDITOR"].includes(membership.role_key) && !scopedBranchId) {
      return json({ error: "branch_selection_required", requestId }, 400, requestId);
    }
    const rows = await env.DB.prepare(
      "SELECT r.id,r.branch_id,r.reconciliation_type,r.provider_code,r.business_date,r.expected_amount,r.counted_amount,r.difference_amount,r.status,r.notes,r.prepared_by,r.approved_by,r.created_at,r.updated_at,(SELECT COUNT(*) FROM reconciliation_items i WHERE i.company_id=r.company_id AND i.reconciliation_session_id=r.id) AS item_count FROM reconciliation_sessions r WHERE r.company_id=?1 AND (?2 IS NULL OR r.branch_id=?2) ORDER BY r.business_date DESC,r.created_at DESC LIMIT 100"
    ).bind(companyId, scopedBranchId).all();
    return json({ data: rows.results || [], requestId }, 200, requestId);
  }

  if (request.method === "GET" && url.pathname === "/v1/ledger/entries") {
    if (!["OWNER","ADMIN","ACCOUNTANT","AUDITOR"].includes(membership.role_key)) return json({ error: "forbidden", requestId }, 403, requestId);
    const [rows, companyLevelEntries] = await Promise.all([
      env.DB.prepare(
        "SELECT e.id,e.branch_id,e.entry_number,e.source_type,e.source_id,e.status,e.currency,e.description,e.created_by,e.posted_by,e.created_at,e.posted_at,COALESCE(SUM(l.debit_amount),0) AS debit_total,COALESCE(SUM(l.credit_amount),0) AS credit_total FROM journal_entries e LEFT JOIN journal_lines l ON l.company_id=e.company_id AND l.journal_entry_id=e.id WHERE e.company_id=?1 AND (?2 IS NULL OR e.branch_id=?2) GROUP BY e.id ORDER BY e.created_at DESC LIMIT 100"
      ).bind(companyId, scopedBranchId).all(),
      env.DB.prepare(
        "SELECT COUNT(*) AS total FROM journal_entries WHERE company_id=?1 AND branch_id IS NULL"
      ).bind(companyId).first(),
    ]);
    return json({
      data: rows.results || [],
      scope: {
        level: scopedBranchId ? "BRANCH" : "COMPANY",
        branchId: scopedBranchId,
        companyLevelEntriesExcluded: scopedBranchId ? Number(companyLevelEntries?.total || 0) : 0,
      },
      requestId,
    }, 200, requestId);
  }

  if (request.method === "GET" && url.pathname === "/v1/payment-intents") {
    const area = await requireArea("MOBILE_MONEY");
    if (area.response) return area.response;
    if (!["OWNER","ADMIN","ACCOUNTANT","AUDITOR","AGENT"].includes(membership.role_key)) return json({ error: "forbidden", requestId }, 403, requestId);
    const rows = await env.DB.prepare(
      "SELECT id,branch_id,source_type,source_id,operation_type,provider_code,provider_reference,external_reference,status,amount,fee_amount,commission_amount,currency,failure_code,created_at,updated_at,resolved_at FROM payment_intents WHERE company_id=?1 AND (?2 IS NULL OR branch_id=?2) ORDER BY created_at DESC LIMIT 100"
    ).bind(companyId, scopedBranchId).all();
    return json({ data: rows.results || [], requestId }, 200, requestId);
  }

  if (request.method === "GET" && url.pathname === "/v1/agency/operations") {
    const area = await requireArea("MOBILE_MONEY");
    if (area.response) return area.response;
    if (!["OWNER","ADMIN","MANAGER","AGENT","ACCOUNTANT","AUDITOR"].includes(membership.role_key)) return json({ error: "forbidden", requestId }, 403, requestId);
    const rows = await env.DB.prepare(
      "SELECT id,branch_id,provider_code,operation_type,status,amount,commission_amount,provider_reference,customer_reference_last4,recording_mode,actor_id,created_at FROM agency_operations WHERE company_id=?1 AND (?2 IS NULL OR branch_id=?2) ORDER BY created_at DESC LIMIT 100"
    ).bind(companyId, scopedBranchId).all();
    return json({ data: rows.results || [], requestId }, 200, requestId);
  }

  if (request.method === "GET" && url.pathname === "/v1/integrations") {
    if (!privileged) return json({ error: "owner_or_admin_required", requestId }, 403, requestId);
    const result = await env.DB.prepare(
      "SELECT provider_code,environment,status,last_health_check_at,last_error_code,updated_at FROM integration_status WHERE company_id=?1 ORDER BY provider_code,environment"
    ).bind(companyId).all();
    return json({ data: result.results || [], requestId }, 200, requestId);
  }

  return json({ error: "not_found", requestId }, 404, requestId);
}

const worker = {
  async scheduled(_controller, env, context) {
    // Delivery remains explicitly off until OID's private endpoint passes staged acceptance.
    if (env.ACCOUNT_EVENT_EMAIL_ENABLED === "true") {
      context.waitUntil(dispatchOpointStaffAccountOutbox(env));
    }
  },
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch (error) {
      const requestId = request.headers.get("cf-ray") || crypto.randomUUID();
      console.error("[opoint] unhandled request error", { type: error?.name || "Error" });
      return json({ error: "internal_error", requestId }, 500, requestId);
    }
  },
};

export { REQUIRED_TABLES, REQUIRED_GUARDS, REQUIRED_INDEXES };

export default worker;
