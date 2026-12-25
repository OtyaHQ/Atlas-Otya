import { readJsonObject as readBody } from "./http-input.mjs";

const READ_ROLES = new Set(["OWNER", "ADMIN", "ACCOUNTANT", "AUDITOR"]);
const WRITE_ROLES = new Set(["OWNER", "ADMIN"]);
const FILE_ROLES = new Set(["OWNER", "ADMIN", "ACCOUNTANT"]);
const VERIFY_ROLES = new Set(["OWNER", "ADMIN", "AUDITOR"]);

const LEGAL_FORMS = new Set([
  "UNKNOWN", "COMPANY_LIMITED_BY_SHARES", "COMPANY_LIMITED_BY_GUARANTEE",
  "SOLE_PROPRIETORSHIP", "PARTNERSHIP", "NGO", "OTHER",
]);
const REGISTRATION_STATUSES = new Set([
  "UNVERIFIED", "PENDING", "REGISTERED", "NOT_REGISTERED", "NOT_APPLICABLE",
]);
const DOCUMENT_TYPES = new Set([
  "CERTIFICATE_OF_INCORPORATION", "MEMORANDUM_AND_ARTICLES", "BUSINESS_REGISTRATION",
  "BENEFICIAL_OWNERSHIP_REGISTER", "SHARE_REGISTER", "DIRECTOR_REGISTER",
  "URA_TIN_CERTIFICATE", "TAX_RETURN", "PDPO_REGISTRATION_CERTIFICATE",
  "PDPO_ANNUAL_COMPLIANCE_REPORT", "NSSF_EMPLOYER_CERTIFICATE",
  "TRADING_LICENSE", "BOARD_RESOLUTION", "EMPLOYMENT_POLICY", "STAFF_HANDBOOK",
  "CONTRACT", "INSURANCE_CERTIFICATE", "OTHER",
]);
const CATEGORIES = new Set([
  "CORPORATE", "TAX", "DATA_PROTECTION", "EMPLOYMENT", "LICENSING", "FINANCIAL", "OTHER",
]);
const APPLICABILITY = new Set(["UNVERIFIED", "APPLICABLE", "NOT_APPLICABLE"]);
const WORKFLOW_STATUS = new Set(["OPEN", "IN_PROGRESS", "FILED", "NOT_APPLICABLE"]);
const RECURRENCES = new Set(["ONCE", "MONTHLY", "QUARTERLY", "ANNUAL", "OTHER"]);

const COMPLIANCE_TEMPLATES = [
  {
    code: "UG-PDPO-ANNUAL-REPORT-FY2025-26",
    title: "PDPO annual data protection and privacy compliance report — FY 2025/26",
    authority: "Personal Data Protection Office (PDPO)",
    category: "DATA_PROTECTION",
    dueOn: "2026-11-23",
    recurrence: "ANNUAL",
    applicabilityNote: "Verify that the responsible controller, collector or processor was registered and falls within the reporting cycle. Confirm whether the report was submitted; do not mark filed without evidence.",
    sourceUrl: "https://pdpo.go.ug/knowledge-center",
  },
  {
    code: "UG-URA-PAYE-MONTHLY",
    title: "Monthly PAYE return and remittance",
    authority: "Uganda Revenue Authority (URA)",
    category: "TAX",
    dueOn: null,
    recurrence: "MONTHLY",
    applicabilityNote: "Applies where the entity has an employer/PAYE obligation. Returns and remittances are generally due by the 15th of the following month; confirm payroll and tax status.",
    sourceUrl: "https://ura.go.ug/en/domestic-taxes/returns/",
  },
  {
    code: "UG-URA-VAT-MONTHLY",
    title: "Monthly VAT return and tax payment",
    authority: "Uganda Revenue Authority (URA)",
    category: "TAX",
    dueOn: null,
    recurrence: "MONTHLY",
    applicabilityNote: "Only for VAT-registered taxpayers. The annual registration threshold was revised to UGX 300 million from 1 July 2026; check taxable turnover, registration status and any voluntary registration.",
    sourceUrl: "https://ura.go.ug/en/revised-value-added-tax-registration-threshold/",
  },
  {
    code: "UG-NSSF-EMPLOYER-MONTHLY",
    title: "NSSF employer contributions",
    authority: "National Social Security Fund (NSSF)",
    category: "EMPLOYMENT",
    dueOn: null,
    recurrence: "MONTHLY",
    applicabilityNote: "Confirm whether the organisation is an employer and whether any statutory exception applies. The government service portal describes 10% employer plus 5% employee contributions, generally remitted by the 15th of the following month.",
    sourceUrl: "https://doingbusiness.finance.go.ug/licensing/nssf-employer-registration",
  },
];

function json(body, status = 200, requestId) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      ...(requestId ? { "X-Request-Id": requestId } : {}),
    },
  });
}

function clean(value, max = 160) {
  return typeof value === "string"
    ? value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max)
    : "";
}

function validDate(value, optional = true) {
  if (value === null || value === undefined || value === "") return optional ? null : undefined;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const parsed = new Date(value + "T00:00:00.000Z");
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value ? undefined : value;
}

function validRecordId(value) {
  return typeof value === "string" && /^[A-Za-z0-9._:-]{1,80}$/.test(value);
}

function safeUrl(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || value.length > 500) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

function roleAllowed(membership, roles) {
  return roles.has(membership?.role_key);
}

function reasonFrom(body) {
  const reason = clean(body?.reason, 300);
  return reason.length >= 4 ? reason : "";
}

async function writeAudit(env, companyId, actorId, action, entityType, entityId, requestId, safeState) {
  await env.DB.prepare(
    "INSERT INTO audit_events (id,company_id,actor_id,action,entity_type,entity_id,request_id,after_state_json) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
  ).bind(crypto.randomUUID(), companyId, actorId, action, entityType, entityId, requestId, JSON.stringify(safeState)).run();
}

function normaliseLegalProfile(body, current) {
  const value = {
    registered_name: body.registeredName === undefined ? (current?.registered_name ?? null) : clean(body.registeredName, 160) || null,
    legal_form: body.legalForm === undefined ? (current?.legal_form ?? "UNKNOWN") : clean(body.legalForm, 48).toUpperCase(),
    jurisdiction_code: body.jurisdictionCode === undefined ? (current?.jurisdiction_code ?? "UG") : clean(body.jurisdictionCode, 3).toUpperCase(),
    incorporation_status: body.incorporationStatus === undefined ? (current?.incorporation_status ?? "UNVERIFIED") : clean(body.incorporationStatus, 24).toUpperCase(),
    registration_reference: body.registrationReference === undefined ? (current?.registration_reference ?? null) : clean(body.registrationReference, 80) || null,
    incorporated_on: body.incorporatedOn === undefined ? (current?.incorporated_on ?? null) : validDate(body.incorporatedOn),
    registered_office: body.registeredOffice === undefined ? (current?.registered_office ?? null) : clean(body.registeredOffice, 240) || null,
    incorporation_document_id: body.incorporationDocumentId === undefined ? (current?.incorporation_document_id ?? null) : (body.incorporationDocumentId || null),
    ura_registration_status: body.uraRegistrationStatus === undefined ? (current?.ura_registration_status ?? "UNVERIFIED") : clean(body.uraRegistrationStatus, 24).toUpperCase(),
    ura_reference_hint: body.uraReferenceHint === undefined ? (current?.ura_reference_hint ?? null) : (clean(body.uraReferenceHint, 80).slice(-4) || null),
    ura_document_id: body.uraDocumentId === undefined ? (current?.ura_document_id ?? null) : (body.uraDocumentId || null),
    pdpo_registration_status: body.pdpoRegistrationStatus === undefined ? (current?.pdpo_registration_status ?? "UNVERIFIED") : clean(body.pdpoRegistrationStatus, 24).toUpperCase(),
    pdpo_reference_hint: body.pdpoReferenceHint === undefined ? (current?.pdpo_reference_hint ?? null) : (clean(body.pdpoReferenceHint, 80).slice(-4) || null),
    pdpo_document_id: body.pdpoDocumentId === undefined ? (current?.pdpo_document_id ?? null) : (body.pdpoDocumentId || null),
  };
  if (!LEGAL_FORMS.has(value.legal_form)) return { error: "invalid_legal_form" };
  if (!/^[A-Z]{2}$/.test(value.jurisdiction_code)) return { error: "invalid_jurisdiction_code" };
  for (const field of ["incorporation_status", "ura_registration_status", "pdpo_registration_status"]) {
    if (!REGISTRATION_STATUSES.has(value[field])) return { error: "invalid_" + field };
  }
  if (body.incorporatedOn !== undefined && value.incorporated_on === undefined) return { error: "invalid_incorporated_on" };
  for (const field of ["incorporation_document_id", "ura_document_id", "pdpo_document_id"]) {
    if (value[field] !== null && !validRecordId(value[field])) return { error: "invalid_" + field };
  }
  for (const field of ["ura_reference_hint", "pdpo_reference_hint"]) {
    if (value[field] !== null && !/^[A-Za-z0-9]{2,4}$/.test(value[field])) {
      return { error: field + "_must_be_last_four_characters_only" };
    }
  }
  if (value.incorporation_status === "REGISTERED"
    && (!value.registered_name || !value.incorporated_on || !value.incorporation_document_id)) {
    return { error: "incorporation_evidence_required" };
  }
  if (value.ura_registration_status === "REGISTERED" && !value.ura_document_id) {
    return { error: "ura_registration_evidence_required" };
  }
  if (value.pdpo_registration_status === "REGISTERED" && !value.pdpo_document_id) {
    return { error: "pdpo_registration_evidence_required" };
  }
  return { value };
}

function obligationState(row) {
  return {
    applicabilityStatus: row.applicability_status,
    workflowStatus: row.workflow_status,
    dueOn: row.due_on,
    recurrence: row.recurrence,
    responsibleMembershipId: row.responsible_membership_id,
    evidenceDocumentId: row.evidence_document_id,
  };
}

async function companyActivationReadiness(env, companyId) {
  const [company, profile, documents, obligations, branches, owners] = await Promise.all([
    env.DB.prepare(
      "SELECT id,display_name,legal_name,status FROM companies WHERE id=?1 LIMIT 1",
    ).bind(companyId).first(),
    env.DB.prepare(
      "SELECT registered_name,legal_form,incorporation_status,ura_registration_status,pdpo_registration_status FROM company_legal_profiles WHERE company_id=?1 LIMIT 1",
    ).bind(companyId).first(),
    env.DB.prepare(
      "SELECT COUNT(*) AS total,SUM(CASE WHEN verification_status='UNVERIFIED' THEN 1 ELSE 0 END) AS unverified,SUM(CASE WHEN verification_status='REJECTED' THEN 1 ELSE 0 END) AS rejected FROM governance_documents WHERE company_id=?1",
    ).bind(companyId).first(),
    env.DB.prepare(
      "SELECT COUNT(*) AS total,SUM(CASE WHEN applicability_status='UNVERIFIED' THEN 1 ELSE 0 END) AS applicability_unverified,SUM(CASE WHEN applicability_status='APPLICABLE' AND workflow_status NOT IN ('FILED','NOT_APPLICABLE') AND due_on IS NOT NULL AND due_on<date('now') THEN 1 ELSE 0 END) AS overdue FROM compliance_obligations WHERE company_id=?1",
    ).bind(companyId).first(),
    env.DB.prepare(
      "SELECT COUNT(*) AS total FROM branches WHERE company_id=?1 AND status='ACTIVE' AND is_primary=1",
    ).bind(companyId).first(),
    env.DB.prepare(
      "SELECT COUNT(*) AS total FROM staff_memberships WHERE company_id=?1 AND role_key='OWNER' AND status='ACTIVE'",
    ).bind(companyId).first(),
  ]);

  const blockers = [];
  const add = (code, message) => blockers.push({ code, message });
  if (!company) add("COMPANY_NOT_FOUND", "The company record could not be verified.");
  else if (company.status === "ACTIVE") {
    return { company, ready: true, blockers: [] };
  } else if (company.status !== "SETUP") {
    add("COMPANY_NOT_IN_SETUP", "Only a company in SETUP can be activated.");
  }

  if (!profile) {
    add("LEGAL_PROFILE_REQUIRED", "Create the company legal profile and resolve its registration classifications.");
  } else {
    if (typeof profile.registered_name !== "string" || profile.registered_name.trim().length < 2) {
      add("REGISTERED_NAME_REQUIRED", "Record the registered legal name.");
    }
    if (!LEGAL_FORMS.has(profile.legal_form) || profile.legal_form === "UNKNOWN") {
      add("LEGAL_FORM_UNRESOLVED", "Select the company's legal form.");
    }
    for (const [field, label] of [
      ["incorporation_status", "incorporation"],
      ["ura_registration_status", "URA registration"],
      ["pdpo_registration_status", "PDPO registration"],
    ]) {
      if (!REGISTRATION_STATUSES.has(profile[field]) || ["UNVERIFIED", "PENDING"].includes(profile[field])) {
        add("REGISTRATION_STATUS_UNRESOLVED", "Resolve the " + label + " status as registered, not registered or not applicable.");
      }
    }
    if (company?.legal_name && profile.registered_name
      && company.legal_name.trim().toLowerCase() !== profile.registered_name.trim().toLowerCase()) {
      add("LEGAL_NAME_MISMATCH", "The legal profile registered name must match the company legal name.");
    }
  }

  if (Number(documents?.unverified ?? 0) > 0) {
    add("GOVERNANCE_DOCUMENTS_UNVERIFIED", "Review all uploaded governance documents; unverified documents block activation.");
  }
  if (Number(documents?.rejected ?? 0) > 0) {
    add("GOVERNANCE_DOCUMENTS_REJECTED", "Replace or resolve rejected governance documents before activation.");
  }
  if (Number(obligations?.applicability_unverified ?? 0) > 0) {
    add("COMPLIANCE_APPLICABILITY_UNRESOLVED", "Classify every compliance obligation as applicable or not applicable.");
  }
  if (Number(obligations?.overdue ?? 0) > 0) {
    add("COMPLIANCE_OBLIGATIONS_OVERDUE", "Resolve overdue applicable compliance obligations before activation.");
  }
  if (Number(branches?.total ?? 0) !== 1) {
    add("PRIMARY_BRANCH_REQUIRED", "Exactly one active primary branch is required.");
  }
  if (Number(owners?.total ?? 0) !== 1) {
    add("SINGLE_ACTIVE_OWNER_REQUIRED", "Exactly one active Owner membership is required; ownership transfer uses a separate controlled process.");
  }

  return { company, ready: blockers.length === 0, blockers };
}

export async function handleGovernanceRoutes(request, env, identity, membership, url, requestId) {
  if (!url.pathname.startsWith("/v1/governance/")) return null;
  if (!env?.DB?.prepare) return json({ error: "database_unavailable", requestId }, 503, requestId);
  if (!roleAllowed(membership, READ_ROLES)) return json({ error: "governance_access_denied", requestId }, 403, requestId);

  const companyId = membership.company_id;
  const actorId = identity.userId;

  if (url.pathname === "/v1/governance/activation-readiness") {
    if (request.method !== "GET") return json({ error: "method_not_allowed", requestId }, 405, requestId);
    if (!roleAllowed(membership, WRITE_ROLES)) return json({ error: "owner_or_admin_required", requestId }, 403, requestId);
    const readiness = await companyActivationReadiness(env, companyId);
    return json({
      data: {
        companyStatus: readiness.company?.status ?? "NOT_FOUND",
        readyToActivate: readiness.ready,
        blockers: readiness.blockers,
      },
      requestId,
    }, 200, requestId);
  }

  if (url.pathname === "/v1/governance/activate-company") {
    if (request.method !== "POST") return json({ error: "method_not_allowed", requestId }, 405, requestId);
    if (membership.role_key !== "OWNER") return json({ error: "owner_required_to_activate_company", requestId }, 403, requestId);
    const parsed = await readBody(request, 4_096);
    if (parsed.error) return json({ error: parsed.error, requestId }, parsed.status, requestId);
    const confirmation = clean(parsed.value.confirmation, 16);
    const reason = reasonFrom(parsed.value);
    if (confirmation !== "ACTIVATE" || reason.length < 12) {
      return json({ error: "activation_confirmation_and_reason_required", requestId }, 400, requestId);
    }
    const readiness = await companyActivationReadiness(env, companyId);
    if (readiness.company?.status === "ACTIVE") {
      return json({ data: { companyId, status: "ACTIVE" }, idempotentReplay: true, requestId }, 200, requestId);
    }
    if (!readiness.ready) {
      return json({
        error: "company_activation_requirements_not_met",
        blockers: readiness.blockers,
        requestId,
      }, 409, requestId);
    }
    try {
      const activated = await env.DB.batch([
        env.DB.prepare(
          "UPDATE companies SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE id=?1 AND status='SETUP'",
        ).bind(companyId),
        env.DB.prepare(
          "INSERT INTO audit_events (id,company_id,actor_id,action,entity_type,entity_id,reason,request_id,after_state_json) SELECT ?1,?2,?3,'COMPANY_ACTIVATED','COMPANY',?2,?4,?5,?6 WHERE changes()=1",
        ).bind(crypto.randomUUID(), companyId, actorId, reason, requestId, JSON.stringify({ previousStatus: "SETUP", status: "ACTIVE" })),
      ]);
      if (Number(activated?.[0]?.meta?.changes ?? 0) !== 1) {
        return json({ error: "company_activation_changed_retry", requestId }, 409, requestId);
      }
      return json({ data: { companyId, status: "ACTIVE" }, requestId }, 200, requestId);
    } catch (error) {
      console.error("[opoint/governance] company activation failed", { type: error?.name || "Error" });
      return json({ error: "company_activation_failed", requestId }, 409, requestId);
    }
  }

  if (request.method === "GET" && url.pathname === "/v1/governance/summary") {
    const [profile, docs, obligations, workforce] = await Promise.all([
      env.DB.prepare(
        "SELECT incorporation_status,ura_registration_status,pdpo_registration_status FROM company_legal_profiles WHERE company_id=?1 LIMIT 1",
      ).bind(companyId).first(),
      env.DB.prepare(
        "SELECT COUNT(*) AS total,SUM(CASE WHEN verification_status='UNVERIFIED' THEN 1 ELSE 0 END) AS unverified,SUM(CASE WHEN verification_status='VERIFIED' THEN 1 ELSE 0 END) AS verified FROM governance_documents WHERE company_id=?1",
      ).bind(companyId).first(),
      env.DB.prepare(
        "SELECT COUNT(*) AS total,SUM(CASE WHEN applicability_status='UNVERIFIED' THEN 1 ELSE 0 END) AS applicability_unverified,SUM(CASE WHEN applicability_status='APPLICABLE' AND workflow_status NOT IN ('FILED','NOT_APPLICABLE') AND due_on IS NOT NULL AND due_on<date('now') THEN 1 ELSE 0 END) AS overdue,SUM(CASE WHEN due_on IS NOT NULL AND due_on>=date('now') AND due_on<=date('now','+30 days') AND workflow_status NOT IN ('FILED','NOT_APPLICABLE') AND applicability_status='APPLICABLE' THEN 1 ELSE 0 END) AS due_next_30_days FROM compliance_obligations WHERE company_id=?1",
      ).bind(companyId).first(),
      env.DB.prepare(
        "SELECT COUNT(*) AS profiles FROM employee_profiles WHERE company_id=?1",
      ).bind(companyId).first(),
    ]);
    return json({
      data: {
        legalProfile: profile ?? {
          incorporation_status: "UNVERIFIED",
          ura_registration_status: "UNVERIFIED",
          pdpo_registration_status: "UNVERIFIED",
        },
        documents: {
          total: Number(docs?.total ?? 0),
          unverified: Number(docs?.unverified ?? 0),
          verified: Number(docs?.verified ?? 0),
        },
        obligations: {
          total: Number(obligations?.total ?? 0),
          applicabilityUnverified: Number(obligations?.applicability_unverified ?? 0),
          overdue: Number(obligations?.overdue ?? 0),
          dueNext30Days: Number(obligations?.due_next_30_days ?? 0),
        },
        workforce: { employeeProfiles: Number(workforce?.profiles ?? 0) },
      },
      requestId,
    }, 200, requestId);
  }

  if (request.method === "GET" && url.pathname === "/v1/governance/obligation-templates") {
    return json({ data: COMPLIANCE_TEMPLATES, requestId }, 200, requestId);
  }

  if (url.pathname === "/v1/governance/legal-profile") {
    if (request.method === "GET") {
      if (!roleAllowed(membership, new Set(["OWNER", "ADMIN", "AUDITOR"]))) {
        return json({ error: "legal_profile_access_denied", requestId }, 403, requestId);
      }
      const profile = await env.DB.prepare(
        "SELECT registered_name,legal_form,jurisdiction_code,incorporation_status,registration_reference,incorporated_on,registered_office,incorporation_document_id,ura_registration_status,ura_reference_hint,ura_document_id,pdpo_registration_status,pdpo_reference_hint,pdpo_document_id,updated_by,updated_at FROM company_legal_profiles WHERE company_id=?1 LIMIT 1",
      ).bind(companyId).first();
      return json({ data: profile ?? null, requestId }, 200, requestId);
    }
    if (request.method !== "PUT") return json({ error: "method_not_allowed", requestId }, 405, requestId);
    if (!roleAllowed(membership, WRITE_ROLES)) return json({ error: "owner_or_admin_required", requestId }, 403, requestId);
    const parsed = await readBody(request, 8_192);
    if (parsed.error) return json({ error: parsed.error, requestId }, parsed.status, requestId);
    const current = await env.DB.prepare(
      "SELECT * FROM company_legal_profiles WHERE company_id=?1 LIMIT 1",
    ).bind(companyId).first();
    const normalised = normaliseLegalProfile(parsed.value, current);
    if (normalised.error) return json({ error: normalised.error, requestId }, 400, requestId);
    const value = normalised.value;
    if (env.ENVIRONMENT === "production" && (value.registered_name !== "Otya Core Limited" || value.jurisdiction_code !== "UG")) {
      return json({ error: "company_identity_mismatch", requestId }, 400, requestId);
    }
    const columns = Object.keys(value);
    const changedFields = columns.filter(key => !current || current[key] !== value[key]);
    if (changedFields.length === 0) return json({ data: current, unchanged: true, requestId }, 200, requestId);
    const profileId = current?.id ?? crypto.randomUUID();
    const placeholders = columns.map((_, index) => "?" + (index + 3)).join(",");
    const actorPlaceholder = "?" + String(columns.length + 3);
    const updates = columns.map(key => key + "=excluded." + key).join(",");
    const insertSql =
      "INSERT INTO company_legal_profiles (id,company_id," + columns.join(",") + ",updated_by) VALUES (?1,?2," +
      placeholders + "," + actorPlaceholder + ") ON CONFLICT(company_id) DO UPDATE SET " +
      updates + ",updated_by=excluded.updated_by,updated_at=CURRENT_TIMESTAMP";
    // Bind values explicitly without ever accepting company_id or actor_id from the caller.
    const values = [profileId, companyId, ...columns.map(key => value[key]), actorId];
    const statement = env.DB.prepare(insertSql).bind(...values);
    try {
      await env.DB.batch([
        statement,
        env.DB.prepare(
          "INSERT INTO company_legal_profile_events (id,company_id,actor_id,event_type,changed_fields_json,request_id) VALUES (?1,?2,?3,?4,?5,?6)",
        ).bind(crypto.randomUUID(), companyId, actorId, current ? "PROFILE_UPDATED" : "PROFILE_CREATED", JSON.stringify(changedFields), requestId),
        env.DB.prepare(
          "INSERT INTO audit_events (id,company_id,actor_id,action,entity_type,entity_id,request_id,after_state_json) VALUES (?1,?2,?3,'LEGAL_PROFILE_UPDATED','COMPANY_LEGAL_PROFILE',?4,?5,?6)",
        ).bind(crypto.randomUUID(), companyId, actorId, profileId, requestId, JSON.stringify({ changedFields })),
      ]);
      const saved = await env.DB.prepare(
        "SELECT registered_name,legal_form,jurisdiction_code,incorporation_status,registration_reference,incorporated_on,registered_office,incorporation_document_id,ura_registration_status,ura_reference_hint,ura_document_id,pdpo_registration_status,pdpo_reference_hint,pdpo_document_id,updated_by,updated_at FROM company_legal_profiles WHERE company_id=?1 LIMIT 1",
      ).bind(companyId).first();
      return json({ data: saved, requestId }, 200, requestId);
    } catch (error) {
      const message = String(error?.message || "");
      if (message.includes("REGISTERED_STATUS_REQUIRES_VERIFIED_DOCUMENT")) {
        return json({ error: "registration_requires_verified_document", requestId }, 409, requestId);
      }
      console.error("[opoint/governance] legal profile write failed", { type: error?.name || "Error" });
      return json({ error: "legal_profile_write_failed", requestId }, 409, requestId);
    }
  }

  if (url.pathname === "/v1/governance/documents") {
    if (request.method === "GET") {
      const rows = await env.DB.prepare(
        "SELECT id,document_type,title,issuing_authority,reference_hint,issued_on,expires_on,verification_status,uploaded_by,verified_by,verified_at,verification_reason,created_at,updated_at FROM governance_documents WHERE company_id=?1 ORDER BY created_at DESC LIMIT 200",
      ).bind(companyId).all();
      return json({ data: rows.results ?? [], requestId }, 200, requestId);
    }
    if (request.method !== "POST") return json({ error: "method_not_allowed", requestId }, 405, requestId);
    if (!roleAllowed(membership, WRITE_ROLES)) return json({ error: "owner_or_admin_required", requestId }, 403, requestId);
    const parsed = await readBody(request, 8_192);
    if (parsed.error) return json({ error: parsed.error, requestId }, parsed.status, requestId);
    const body = parsed.value;
    const storedFileId = clean(body.storedFileId, 80);
    const type = clean(body.documentType, 48).toUpperCase();
    const title = clean(body.title, 160);
    const issuer = clean(body.issuingAuthority, 120) || null;
    const rawReferenceHint = clean(body.referenceHint, 80);
    const referenceHint = rawReferenceHint ? rawReferenceHint.slice(-4) : null;
    const issuedOn = validDate(body.issuedOn);
    const expiresOn = validDate(body.expiresOn);
    const reason = reasonFrom(body);
    if (!validRecordId(storedFileId)) return json({ error: "stored_file_required", requestId }, 400, requestId);
    if (!DOCUMENT_TYPES.has(type)) return json({ error: "invalid_document_type", requestId }, 400, requestId);
    if (title.length < 2 || !reason) return json({ error: "title_and_reason_required", requestId }, 400, requestId);
    if (referenceHint && !/^[A-Za-z0-9]{2,4}$/.test(referenceHint)) {
      return json({ error: "reference_hint_must_be_last_four_characters_only", requestId }, 400, requestId);
    }
    if ((body.issuedOn !== undefined && issuedOn === undefined) || (body.expiresOn !== undefined && expiresOn === undefined)) {
      return json({ error: "invalid_document_date", requestId }, 400, requestId);
    }
    if (issuedOn && expiresOn && expiresOn < issuedOn) return json({ error: "document_expiry_before_issue", requestId }, 400, requestId);
    const stored = await env.DB.prepare(
      "SELECT id,classification,size_bytes FROM stored_files WHERE company_id=?1 AND id=?2 LIMIT 1",
    ).bind(companyId, storedFileId).first();
    if (!stored) return json({ error: "company_file_not_found", requestId }, 404, requestId);
    if (stored.classification === "PUBLIC" || Number(stored.size_bytes) <= 0) {
      return json({ error: "private_nonempty_company_file_required", requestId }, 409, requestId);
    }
    const documentId = crypto.randomUUID();
    try {
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO governance_documents (id,company_id,stored_file_id,document_type,title,issuing_authority,reference_hint,issued_on,expires_on,uploaded_by) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        ).bind(documentId, companyId, storedFileId, type, title, issuer, referenceHint, issuedOn, expiresOn, actorId),
        env.DB.prepare(
          "INSERT INTO governance_document_events (id,company_id,document_id,actor_id,event_type,previous_status,next_status,reason,request_id) VALUES (?1,?2,?3,?4,'DOCUMENT_REGISTERED',NULL,'UNVERIFIED',?5,?6)",
        ).bind(crypto.randomUUID(), companyId, documentId, actorId, reason, requestId),
        env.DB.prepare(
          "INSERT INTO audit_events (id,company_id,actor_id,action,entity_type,entity_id,request_id,after_state_json) VALUES (?1,?2,?3,'GOVERNANCE_DOCUMENT_REGISTERED','GOVERNANCE_DOCUMENT',?4,?5,?6)",
        ).bind(crypto.randomUUID(), companyId, actorId, documentId, requestId, JSON.stringify({ documentType: type, verificationStatus: "UNVERIFIED" })),
      ]);
      return json({ data: { id: documentId, verificationStatus: "UNVERIFIED" }, requestId }, 201, requestId);
    } catch (error) {
      console.error("[opoint/governance] document registration failed", { type: error?.name || "Error" });
      return json({ error: "governance_document_registration_failed", requestId }, 409, requestId);
    }
  }

  const verifyDocumentMatch = url.pathname.match(/^\/v1\/governance\/documents\/([A-Za-z0-9._:-]{1,80})\/verify$/);
  if (verifyDocumentMatch) {
    if (request.method !== "POST") return json({ error: "method_not_allowed", requestId }, 405, requestId);
    if (!roleAllowed(membership, VERIFY_ROLES)) return json({ error: "independent_reviewer_role_required", requestId }, 403, requestId);
    const parsed = await readBody(request, 4_096);
    if (parsed.error) return json({ error: parsed.error, requestId }, parsed.status, requestId);
    const documentId = verifyDocumentMatch[1];
    const decision = clean(parsed.value.decision, 16).toUpperCase();
    const reason = reasonFrom(parsed.value);
    if (!["VERIFIED", "REJECTED"].includes(decision) || !reason) {
      return json({ error: "verification_decision_and_reason_required", requestId }, 400, requestId);
    }
    const document = await env.DB.prepare(
      "SELECT id,document_type,uploaded_by,verification_status FROM governance_documents WHERE company_id=?1 AND id=?2 LIMIT 1",
    ).bind(companyId, documentId).first();
    if (!document) return json({ error: "governance_document_not_found", requestId }, 404, requestId);
    if (document.verification_status !== "UNVERIFIED") return json({ error: "document_already_reviewed", requestId }, 409, requestId);
    if (document.uploaded_by === actorId) return json({ error: "independent_document_reviewer_required", requestId }, 409, requestId);
    try {
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE governance_documents SET verification_status=?1,verified_by=?2,verified_at=CURRENT_TIMESTAMP,verification_reason=?3,updated_at=CURRENT_TIMESTAMP WHERE company_id=?4 AND id=?5 AND verification_status='UNVERIFIED'",
        ).bind(decision, actorId, reason, companyId, documentId),
        env.DB.prepare(
          "INSERT INTO governance_document_events (id,company_id,document_id,actor_id,event_type,previous_status,next_status,reason,request_id) VALUES (?1,?2,?3,?4,?5,'UNVERIFIED',?6,?7,?8)",
        ).bind(crypto.randomUUID(), companyId, documentId, actorId, decision === "VERIFIED" ? "DOCUMENT_VERIFIED" : "DOCUMENT_REJECTED", decision, reason, requestId),
        env.DB.prepare(
          "INSERT INTO audit_events (id,company_id,actor_id,action,entity_type,entity_id,request_id,after_state_json) VALUES (?1,?2,?3,?4,'GOVERNANCE_DOCUMENT',?5,?6,?7)",
        ).bind(crypto.randomUUID(), companyId, actorId, "GOVERNANCE_DOCUMENT_" + decision, documentId, requestId, JSON.stringify({ previousStatus: "UNVERIFIED", nextStatus: decision })),
      ]);
      return json({ data: { id: documentId, verificationStatus: decision, verifiedBy: actorId }, requestId }, 200, requestId);
    } catch (error) {
      console.error("[opoint/governance] document verification failed", { type: error?.name || "Error" });
      return json({ error: "governance_document_verification_failed", requestId }, 409, requestId);
    }
  }

  if (url.pathname === "/v1/governance/obligations") {
    if (request.method === "GET") {
      const status = clean(url.searchParams.get("status"), 24).toUpperCase();
      const category = clean(url.searchParams.get("category"), 24).toUpperCase();
      if (status && !WORKFLOW_STATUS.has(status)) return json({ error: "invalid_status_filter", requestId }, 400, requestId);
      if (category && !CATEGORIES.has(category)) return json({ error: "invalid_category_filter", requestId }, 400, requestId);
      const rows = await env.DB.prepare(
        "SELECT o.id,o.obligation_code,o.title,o.authority,o.category,o.jurisdiction_code,o.applicability_status,o.workflow_status,o.due_on,o.recurrence,o.responsible_membership_id,sm.display_name AS responsible_name,o.official_source_url,o.filing_reference,o.evidence_document_id,o.completed_at,o.notes,o.created_at,o.updated_at,CASE WHEN o.applicability_status='APPLICABLE' AND o.workflow_status NOT IN ('FILED','NOT_APPLICABLE') AND o.due_on<date('now') THEN 1 ELSE 0 END AS is_overdue FROM compliance_obligations o LEFT JOIN staff_memberships sm ON sm.company_id=o.company_id AND sm.id=o.responsible_membership_id WHERE o.company_id=?1 AND (?2='' OR o.workflow_status=?2) AND (?3='' OR o.category=?3) ORDER BY CASE WHEN o.due_on IS NULL THEN 1 ELSE 0 END,o.due_on,o.created_at DESC LIMIT 250",
      ).bind(companyId, status, category).all();
      return json({ data: rows.results ?? [], requestId }, 200, requestId);
    }
    if (request.method !== "POST") return json({ error: "method_not_allowed", requestId }, 405, requestId);
    if (!roleAllowed(membership, WRITE_ROLES)) return json({ error: "owner_or_admin_required", requestId }, 403, requestId);
    const parsed = await readBody(request, 8_192);
    if (parsed.error) return json({ error: parsed.error, requestId }, parsed.status, requestId);
    const body = parsed.value;
    const obligationCode = clean(body.obligationCode, 80).toUpperCase();
    const title = clean(body.title, 180);
    const authority = clean(body.authority, 120);
    const category = clean(body.category, 24).toUpperCase();
    const jurisdictionCode = clean(body.jurisdictionCode || "UG", 3).toUpperCase();
    const applicabilityStatus = clean(body.applicabilityStatus || "UNVERIFIED", 24).toUpperCase();
    const dueOn = validDate(body.dueOn);
    const recurrence = clean(body.recurrence || "ONCE", 16).toUpperCase();
    const sourceUrl = safeUrl(body.officialSourceUrl);
    const responsibleId = body.responsibleMembershipId ? clean(body.responsibleMembershipId, 80) : null;
    const notes = clean(body.notes, 1_000) || null;
    const reason = reasonFrom(body);
    if (!/^[A-Z0-9][A-Z0-9._:-]{2,79}$/.test(obligationCode)) return json({ error: "invalid_obligation_code", requestId }, 400, requestId);
    if (title.length < 3 || authority.length < 2 || !reason) return json({ error: "title_authority_and_reason_required", requestId }, 400, requestId);
    if (!CATEGORIES.has(category) || !APPLICABILITY.has(applicabilityStatus) || !RECURRENCES.has(recurrence)) {
      return json({ error: "invalid_obligation_classification", requestId }, 400, requestId);
    }
    if (!/^[A-Z]{2}$/.test(jurisdictionCode)) return json({ error: "invalid_jurisdiction_code", requestId }, 400, requestId);
    if (body.dueOn !== undefined && dueOn === undefined) return json({ error: "invalid_due_on", requestId }, 400, requestId);
    if (body.officialSourceUrl && sourceUrl === undefined) return json({ error: "official_source_must_be_https", requestId }, 400, requestId);
    if (responsibleId) {
      const owner = await env.DB.prepare(
        "SELECT id FROM staff_memberships WHERE company_id=?1 AND id=?2 AND status='ACTIVE' LIMIT 1",
      ).bind(companyId, responsibleId).first();
      if (!owner) return json({ error: "active_responsible_membership_required", requestId }, 409, requestId);
    }
    const workflowStatus = applicabilityStatus === "NOT_APPLICABLE" ? "NOT_APPLICABLE" : "OPEN";
    const obligationId = crypto.randomUUID();
    const safeState = {
      applicabilityStatus,
      workflowStatus,
      dueOn,
      recurrence,
      responsibleMembershipId: responsibleId,
    };
    try {
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO compliance_obligations (id,company_id,obligation_code,title,authority,category,jurisdiction_code,applicability_status,workflow_status,due_on,recurrence,responsible_membership_id,official_source_url,notes,created_by,updated_by) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?15)",
        ).bind(obligationId, companyId, obligationCode, title, authority, category, jurisdictionCode, applicabilityStatus, workflowStatus, dueOn, recurrence, responsibleId, sourceUrl, notes, actorId),
        env.DB.prepare(
          "INSERT INTO compliance_obligation_events (id,company_id,obligation_id,actor_id,event_type,previous_state_json,next_state_json,reason,request_id) VALUES (?1,?2,?3,?4,'OBLIGATION_CREATED',NULL,?5,?6,?7)",
        ).bind(crypto.randomUUID(), companyId, obligationId, actorId, JSON.stringify(safeState), reason, requestId),
        env.DB.prepare(
          "INSERT INTO audit_events (id,company_id,actor_id,action,entity_type,entity_id,request_id,after_state_json) VALUES (?1,?2,?3,'COMPLIANCE_OBLIGATION_CREATED','COMPLIANCE_OBLIGATION',?4,?5,?6)",
        ).bind(crypto.randomUUID(), companyId, actorId, obligationId, requestId, JSON.stringify({ obligationCode, category, ...safeState })),
      ]);
      return json({ data: { id: obligationId, obligationCode, ...safeState }, requestId }, 201, requestId);
    } catch (error) {
      console.error("[opoint/governance] obligation creation failed", { type: error?.name || "Error" });
      return json({ error: "compliance_obligation_creation_failed", requestId }, 409, requestId);
    }
  }

  const obligationEventsMatch = url.pathname.match(/^\/v1\/governance\/obligations\/([A-Za-z0-9._:-]{1,80})\/events$/);
  if (obligationEventsMatch) {
    if (request.method !== "GET") return json({ error: "method_not_allowed", requestId }, 405, requestId);
    const rows = await env.DB.prepare(
      "SELECT id,actor_id,event_type,previous_state_json,next_state_json,reason,request_id,created_at FROM compliance_obligation_events WHERE company_id=?1 AND obligation_id=?2 ORDER BY created_at DESC LIMIT 100",
    ).bind(companyId, obligationEventsMatch[1]).all();
    return json({ data: rows.results ?? [], requestId }, 200, requestId);
  }

  const obligationMatch = url.pathname.match(/^\/v1\/governance\/obligations\/([A-Za-z0-9._:-]{1,80})$/);
  if (obligationMatch) {
    if (request.method !== "PATCH") return json({ error: "method_not_allowed", requestId }, 405, requestId);
    if (!roleAllowed(membership, new Set(["OWNER", "ADMIN", "ACCOUNTANT"]))) {
      return json({ error: "compliance_update_forbidden", requestId }, 403, requestId);
    }
    const parsed = await readBody(request, 8_192);
    if (parsed.error) return json({ error: parsed.error, requestId }, parsed.status, requestId);
    const body = parsed.value;
    const reason = reasonFrom(body);
    if (!reason) return json({ error: "reason_required", requestId }, 400, requestId);
    if (body.applicabilityStatus !== undefined && !roleAllowed(membership, WRITE_ROLES)) {
      return json({ error: "owner_or_admin_required_to_confirm_legal_applicability", requestId }, 403, requestId);
    }
    if (body.workflowStatus === "NOT_APPLICABLE" && !roleAllowed(membership, WRITE_ROLES)) {
      return json({ error: "owner_or_admin_required_to_mark_not_applicable", requestId }, 403, requestId);
    }
    const obligationId = obligationMatch[1];
    const current = await env.DB.prepare(
      "SELECT * FROM compliance_obligations WHERE company_id=?1 AND id=?2 LIMIT 1",
    ).bind(companyId, obligationId).first();
    if (!current) return json({ error: "compliance_obligation_not_found", requestId }, 404, requestId);
    if (current.workflow_status === "FILED" && body.workflowStatus && body.workflowStatus !== "FILED") {
      return json({ error: "filed_obligation_is_terminal_create_a_new_cycle", requestId }, 409, requestId);
    }

    const applicabilityStatus = body.applicabilityStatus === undefined
      ? current.applicability_status : clean(body.applicabilityStatus, 24).toUpperCase();
    let workflowStatus = body.workflowStatus === undefined
      ? current.workflow_status : clean(body.workflowStatus, 24).toUpperCase();
    const dueOn = body.dueOn === undefined ? current.due_on : validDate(body.dueOn);
    const recurrence = body.recurrence === undefined ? current.recurrence : clean(body.recurrence, 16).toUpperCase();
    const responsibleId = body.responsibleMembershipId === undefined
      ? current.responsible_membership_id : (body.responsibleMembershipId ? clean(body.responsibleMembershipId, 80) : null);
    const sourceUrl = body.officialSourceUrl === undefined ? current.official_source_url : safeUrl(body.officialSourceUrl);
    const filingReference = body.filingReference === undefined ? current.filing_reference : clean(body.filingReference, 120) || null;
    const evidenceDocumentId = body.evidenceDocumentId === undefined
      ? current.evidence_document_id : (body.evidenceDocumentId ? clean(body.evidenceDocumentId, 80) : null);
    const notes = body.notes === undefined ? current.notes : clean(body.notes, 1_000) || null;

    if (!APPLICABILITY.has(applicabilityStatus) || !WORKFLOW_STATUS.has(workflowStatus) || !RECURRENCES.has(recurrence)) {
      return json({ error: "invalid_obligation_state", requestId }, 400, requestId);
    }
    if (body.dueOn !== undefined && dueOn === undefined) return json({ error: "invalid_due_on", requestId }, 400, requestId);
    if (body.officialSourceUrl && sourceUrl === undefined) return json({ error: "official_source_must_be_https", requestId }, 400, requestId);
    if (applicabilityStatus === "NOT_APPLICABLE") workflowStatus = "NOT_APPLICABLE";
    if (workflowStatus === "NOT_APPLICABLE" && applicabilityStatus !== "NOT_APPLICABLE") {
      return json({ error: "not_applicable_status_requires_confirmed_non_applicability", requestId }, 409, requestId);
    }
    if (workflowStatus === "FILED" && applicabilityStatus !== "APPLICABLE") {
      return json({ error: "confirm_applicability_before_filing", requestId }, 409, requestId);
    }
    if (responsibleId) {
      const owner = await env.DB.prepare(
        "SELECT id FROM staff_memberships WHERE company_id=?1 AND id=?2 AND status='ACTIVE' LIMIT 1",
      ).bind(companyId, responsibleId).first();
      if (!owner) return json({ error: "active_responsible_membership_required", requestId }, 409, requestId);
    }
    if (evidenceDocumentId) {
      const evidence = await env.DB.prepare(
        "SELECT id FROM governance_documents WHERE company_id=?1 AND id=?2 AND verification_status='VERIFIED' LIMIT 1",
      ).bind(companyId, evidenceDocumentId).first();
      if (!evidence) return json({ error: "verified_company_evidence_required", requestId }, 409, requestId);
    }
    if (workflowStatus === "FILED" && !evidenceDocumentId) {
      return json({ error: "verified_filing_evidence_required", requestId }, 409, requestId);
    }

    const completedAt = workflowStatus === "FILED" ? (current.completed_at || new Date().toISOString()) : current.completed_at;
    const previousState = obligationState(current);
    const nextState = {
      applicabilityStatus,
      workflowStatus,
      dueOn,
      recurrence,
      responsibleMembershipId: responsibleId,
      evidenceDocumentId,
    };
    const changedFields = [];
    if (previousState.applicabilityStatus !== applicabilityStatus) changedFields.push("applicabilityStatus");
    if (previousState.workflowStatus !== workflowStatus) changedFields.push("workflowStatus");
    if (previousState.dueOn !== dueOn) changedFields.push("dueOn");
    if (previousState.recurrence !== recurrence) changedFields.push("recurrence");
    if (previousState.responsibleMembershipId !== responsibleId) changedFields.push("responsibleMembershipId");
    if (previousState.evidenceDocumentId !== evidenceDocumentId) changedFields.push("evidenceDocumentId");
    if (changedFields.length === 0 && current.filing_reference === filingReference && current.notes === notes && current.official_source_url === sourceUrl) {
      return json({ data: { id: obligationId, ...nextState }, unchanged: true, requestId }, 200, requestId);
    }
    const eventType = workflowStatus !== current.workflow_status ? "STATUS_CHANGED"
      : applicabilityStatus !== current.applicability_status ? "APPLICABILITY_CONFIRMED"
      : dueOn !== current.due_on ? "DUE_DATE_CHANGED"
      : responsibleId !== current.responsible_membership_id ? "OWNER_CHANGED"
      : evidenceDocumentId !== current.evidence_document_id ? "EVIDENCE_ATTACHED"
      : "OBLIGATION_UPDATED";
    try {
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE compliance_obligations SET applicability_status=?1,workflow_status=?2,due_on=?3,recurrence=?4,responsible_membership_id=?5,official_source_url=?6,filing_reference=?7,evidence_document_id=?8,completed_at=?9,notes=?10,updated_by=?11,updated_at=CURRENT_TIMESTAMP WHERE company_id=?12 AND id=?13",
        ).bind(applicabilityStatus, workflowStatus, dueOn, recurrence, responsibleId, sourceUrl, filingReference, evidenceDocumentId, completedAt, notes, actorId, companyId, obligationId),
        env.DB.prepare(
          "INSERT INTO compliance_obligation_events (id,company_id,obligation_id,actor_id,event_type,previous_state_json,next_state_json,reason,request_id) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        ).bind(crypto.randomUUID(), companyId, obligationId, actorId, eventType, JSON.stringify(previousState), JSON.stringify(nextState), reason, requestId),
        env.DB.prepare(
          "INSERT INTO audit_events (id,company_id,actor_id,action,entity_type,entity_id,request_id,before_state_json,after_state_json) VALUES (?1,?2,?3,'COMPLIANCE_OBLIGATION_UPDATED','COMPLIANCE_OBLIGATION',?4,?5,?6,?7)",
        ).bind(crypto.randomUUID(), companyId, actorId, obligationId, requestId, JSON.stringify(previousState), JSON.stringify(nextState)),
      ]);
      return json({ data: { id: obligationId, ...nextState, completedAt }, requestId }, 200, requestId);
    } catch (error) {
      if (String(error?.message || "").includes("FILED_REQUIRES_VERIFIED_EVIDENCE")) {
        return json({ error: "verified_filing_evidence_required", requestId }, 409, requestId);
      }
      console.error("[opoint/governance] obligation update failed", { type: error?.name || "Error" });
      return json({ error: "compliance_obligation_update_failed", requestId }, 409, requestId);
    }
  }

  return json({ error: "governance_route_not_found", requestId }, 404, requestId);
}
