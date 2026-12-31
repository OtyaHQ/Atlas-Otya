import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.mjs";

const COMPANY_NAME = "Synthetic Otya";
const COMPANY_IDEMPOTENCY = "synthetic-owner-bootstrap-001";
const ASSIGNMENT_IDEMPOTENCY = "synthetic-work-assignment-001";

class WorkforceMemoryD1 {
  constructor() {
    this.companies = new Map();
    this.branches = new Map();
    this.memberships = new Map();
    this.employeeProfiles = new Map();
    this.creationRequests = new Map();
    this.invitations = new Map();
    this.assignments = new Map();
    this.legalProfile = null;
    this.preparedQueries = [];
    this.batches = [];
    this.ignoredWrites = [];
  }

  prepare(sql) {
    const statement = {
      sql,
      values: [],
      bind: (...values) => {
        statement.values = values;
        return statement;
      },
      first: async () => {
        this.preparedQueries.push({ kind: "first", sql: statement.sql, values: [...statement.values] });
        return this.first(statement.sql, statement.values);
      },
      all: async () => {
        this.preparedQueries.push({ kind: "all", sql: statement.sql, values: [...statement.values] });
        return { results: this.all(statement.sql, statement.values) };
      },
      run: async () => {
        this.preparedQueries.push({ kind: "run", sql: statement.sql, values: [...statement.values] });
        return { meta: { changes: 1 } };
      },
    };
    return statement;
  }

  async batch(statements) {
    const snapshot = statements.map(statement => ({
      sql: statement.sql,
      values: [...statement.values],
    }));
    this.batches.push(snapshot);
    for (const statement of statements) {
      this.apply(statement.sql, statement.values);
    }
    return statements.map(() => ({ success: true, meta: { changes: 1 } }));
  }

  first(sql, values) {
    if (sql.includes("FROM companies WHERE id=?1")) {
      const company = this.companies.get(values[0]);
      return company ? { id: company.id, display_name: company.display_name, legal_name: company.legal_name, status: company.status } : null;
    }

    if (sql.includes("FROM company_legal_profiles WHERE company_id=?1")) {
      return this.legalProfile ? { ...this.legalProfile } : null;
    }

    if (sql.includes("FROM governance_documents WHERE company_id=?1")) {
      return { total: 0, unverified: 0, rejected: 0 };
    }

    if (sql.includes("FROM compliance_obligations WHERE company_id=?1")) {
      return { total: 0, applicability_unverified: 0, overdue: 0 };
    }

    if (sql.includes("FROM branches WHERE company_id=?1 AND status='ACTIVE' AND is_primary=1")) {
      const total = [...this.branches.values()].filter(row =>
        row.company_id === values[0] && row.status === "ACTIVE" && row.is_primary === 1,
      ).length;
      return { total };
    }

    if (sql.includes("FROM staff_memberships WHERE company_id=?1 AND role_key='OWNER' AND status='ACTIVE'")) {
      const total = [...this.memberships.values()].filter(row =>
        row.company_id === values[0] && row.role_key === "OWNER" && row.status === "ACTIVE",
      ).length;
      return { total };
    }

    if (sql.includes("FROM company_creation_requests")) {
      const key = values[0] + "|" + values[1];
      return this.creationRequests.get(key) ?? null;
    }

    if (sql === "SELECT id FROM companies LIMIT 1") {
      const company = this.companies.values().next().value;
      return company ? { id: company.id } : null;
    }

    if (sql.includes("FROM staff_memberships sm JOIN companies c")) {
      const [identitySubject, companyId] = values;
      const membership = [...this.memberships.values()].find(row =>
        row.identity_subject === identitySubject
        && row.company_id === companyId
        && row.status === "ACTIVE"
        && ["SETUP", "ACTIVE"].includes(this.companies.get(companyId)?.status),
      );
      return membership ? this.membershipProjection(membership) : null;
    }

    if (sql.includes("FROM branches WHERE company_id=?1")) {
      const [companyId, branchId] = values;
      const branch = this.branches.get(branchId);
      if (!branch || branch.company_id !== companyId) return null;
      if (sql.includes("status='ACTIVE'") && branch.status !== "ACTIVE") return null;
      return { id: branch.id, status: branch.status };
    }

    if (sql.includes("FROM staff_memberships WHERE company_id=?1 AND lower(trim")) {
      const [companyId, email] = values;
      const membership = [...this.memberships.values()].find(row =>
        row.company_id === companyId && row.email.toLowerCase().trim() === email,
      );
      return membership ? { id: membership.id, status: membership.status } : null;
    }

    if (sql.includes("FROM staff_memberships WHERE company_id=?1 AND (identity_subject")) {
      const [companyId, identitySubject, email] = values;
      const membership = [...this.memberships.values()].find(row =>
        row.company_id === companyId
        && (row.identity_subject === identitySubject || row.email.toLowerCase().trim() === email),
      );
      return membership ? { id: membership.id, status: membership.status } : null;
    }

    if (sql.includes("FROM employee_profiles WHERE company_id=?1 AND staff_membership_id=?2")) {
      const profile = this.employeeProfiles.get(values[0] + "|" + values[1]);
      return profile ? { employment_status: profile.employment_status } : null;
    }

    if (sql.includes("FROM staff_memberships WHERE company_id=?1 AND id=?2")) {
      const [companyId, membershipId] = values;
      const membership = this.memberships.get(membershipId);
      if (!membership || membership.company_id !== companyId) return null;
      if (sql.includes("identity_subject")) return {
        id: membership.id,
        identity_subject: membership.identity_subject,
        role_key: membership.role_key,
        status: membership.status,
      };
      return { id: membership.id, role_key: membership.role_key, status: membership.status };
    }

    if (sql.includes("FROM staff_invitations i JOIN companies c")) {
      const [tokenDigest] = values;
      const invite = [...this.invitations.values()].find(row =>
        row.token_digest === tokenDigest && row.status === "PENDING",
      );
      if (!invite) return null;
      const company = this.companies.get(invite.company_id);
      const branch = invite.branch_id ? this.branches.get(invite.branch_id) : null;
      return {
        id: invite.id,
        company_id: invite.company_id,
        email_normalized: invite.email_normalized,
        display_name: invite.display_name,
        branch_id: invite.branch_id,
        role_key: invite.role_key,
        status: invite.status,
        expires_at: invite.expires_at,
        company_status: company?.status,
        company_name: company?.display_name,
        branch_status: branch?.status ?? null,
      };
    }

    if (sql.includes("FROM staff_invitations WHERE company_id=?1 AND email_normalized")) {
      const [companyId, email] = values;
      const invite = [...this.invitations.values()].find(row =>
        row.company_id === companyId && row.email_normalized === email && row.status === "PENDING",
      );
      return invite ? { id: invite.id, status: invite.status, delivery_status: invite.delivery_status } : null;
    }

    if (sql.includes("FROM staff_invitations WHERE company_id=?1 AND id=?2")) {
      const [companyId, invitationId] = values;
      const invite = this.invitations.get(invitationId);
      return invite?.company_id === companyId ? { ...invite } : null;
    }

    if (sql.includes("FROM staff_work_assignments WHERE company_id=?1 AND idempotency_key=?2")) {
      const [companyId, key] = values;
      const assignment = [...this.assignments.values()].find(row =>
        row.company_id === companyId && row.idempotency_key === key,
      );
      return assignment ? {
        id: assignment.id,
        request_fingerprint: assignment.request_fingerprint,
        status: assignment.status,
        staff_membership_id: assignment.staff_membership_id,
        branch_id: assignment.branch_id,
        work_area: assignment.work_area,
        duty_role: assignment.duty_role,
      } : null;
    }

    if (sql.includes("FROM staff_work_assignments a JOIN branches b")) {
      const [companyId, membershipId, branchId, workArea] = values;
      const assignment = [...this.assignments.values()].find(row =>
        row.company_id === companyId
        && row.staff_membership_id === membershipId
        && row.branch_id === branchId
        && row.work_area === workArea
        && row.status === "ACTIVE"
        && this.branches.get(branchId)?.status === "ACTIVE",
      );
      return assignment ? { ...assignment } : null;
    }

    throw new Error("Unexpected D1 first() query in synthetic workforce acceptance test: " + sql);
  }

  all(sql, values) {
    if (sql.includes("FROM staff_memberships sm JOIN companies c")
      && sql.includes("sm.status = 'ACTIVE'")) {
      const [identitySubject] = values;
      return [...this.memberships.values()]
        .filter(row => row.identity_subject === identitySubject
          && row.status === "ACTIVE"
          && ["SETUP", "ACTIVE"].includes(this.companies.get(row.company_id)?.status))
        .map(row => {
          const company = this.companies.get(row.company_id);
          const branch = this.branches.get(row.branch_id);
          return {
            ...this.membershipProjection(row),
            company_slug: company?.slug,
            company_status: company?.status,
            branch_name: branch?.name ?? null,
          };
        });
    }

    if (sql.includes("FROM staff_memberships sm JOIN companies c")
      && sql.includes("sm.status='PENDING'")) {
      const [identitySubject] = values;
      return [...this.memberships.values()]
        .filter(row => row.identity_subject === identitySubject && row.status === "PENDING")
        .map(row => ({
          membership_id: row.id,
          company_id: row.company_id,
          company_name: this.companies.get(row.company_id)?.display_name,
          company_slug: this.companies.get(row.company_id)?.slug,
          display_name: row.display_name,
          email: row.email,
          role_key: row.role_key,
          status: row.status,
          created_at: row.created_at,
        }));
    }

    if (sql.includes("FROM products WHERE company_id")) return [];

    throw new Error("Unexpected D1 all() query in synthetic workforce acceptance test: " + sql);
  }

  membershipProjection(row) {
    return {
      membership_id: row.id,
      company_id: row.company_id,
      branch_id: row.branch_id,
      display_name: row.display_name,
      email: row.email,
      role_key: row.role_key,
      status: row.status,
      company_name: this.companies.get(row.company_id)?.display_name,
      company_status: this.companies.get(row.company_id)?.status,
    };
  }

  apply(sql, values) {
    if (sql.startsWith("UPDATE companies SET status='ACTIVE'")) {
      const company = this.companies.get(values[0]);
      if (company?.status === "SETUP") company.status = "ACTIVE";
      return;
    }

    if (sql.startsWith("INSERT INTO company_legal_profiles ")) {
      const start = sql.indexOf("(");
      const end = sql.indexOf(")", start);
      const columns = sql.slice(start + 1, end).split(",").map(value => value.trim());
      const profile = {};
      for (let index = 0; index < columns.length; index += 1) {
        profile[columns[index]] = values[index];
      }
      this.legalProfile = profile;
      return;
    }

    if (sql.startsWith("INSERT INTO companies ")) {
      const [id, slug, displayName, legalName] = values;
      this.companies.set(id, {
        id, slug, display_name: displayName, legal_name: legalName,
        country_code: "UG", default_currency: "UGX", timezone: "Africa/Kampala", status: "SETUP",
      });
      return;
    }

    if (sql.startsWith("INSERT INTO branches ")) {
      const [id, companyId, name] = values;
      this.branches.set(id, {
        id, company_id: companyId, branch_code: "MAIN", name,
        status: "ACTIVE", is_primary: 1,
      });
      return;
    }

    if (sql.startsWith("INSERT INTO staff_memberships ")) {
      const [id, companyId, branchId, identitySubject, displayName, email] = values;
      const isPending = sql.includes("'PENDING'");
      const roleKey = isPending ? values[6] : "OWNER";
      const status = isPending ? "PENDING" : "ACTIVE";
      this.memberships.set(id, {
        id, company_id: companyId, branch_id: branchId, identity_subject: identitySubject,
        display_name: displayName, email, role_key: roleKey, status,
        created_at: new Date().toISOString(),
      });
      return;
    }

    if (sql.startsWith("INSERT INTO company_creation_requests ")) {
      const [, identitySubject, idempotencyKey, fingerprint, companyId, responseBody] = values;
      this.creationRequests.set(identitySubject + "|" + idempotencyKey, {
        request_fingerprint: fingerprint,
        response_body_json: responseBody,
        company_id: companyId,
      });
      return;
    }

    if (sql.startsWith("INSERT INTO staff_invitations ")) {
      const [id, companyId, email, emailNormalized, displayName, branchId, roleKey, tokenDigest, invitedBy, expiresAt] = values;
      this.invitations.set(id, {
        id, company_id: companyId, email, email_normalized: emailNormalized,
        display_name: displayName, branch_id: branchId, role_key: roleKey,
        token_digest: tokenDigest, status: "PENDING", delivery_status: "PENDING",
        invited_by: invitedBy, expires_at: expiresAt,
      });
      return;
    }

    if (sql.startsWith("UPDATE staff_invitations SET delivery_status=")) {
      const [deliveryStatus, companyId, invitationId] = values;
      const invite = this.invitations.get(invitationId);
      if (invite?.company_id === companyId && invite.status === "PENDING") invite.delivery_status = deliveryStatus;
      return;
    }

    if (sql.startsWith("UPDATE staff_invitations SET status='ACCEPTED'")) {
      const [membershipId, companyId, invitationId] = values;
      const invite = this.invitations.get(invitationId);
      if (invite?.company_id === companyId && invite.status === "PENDING") {
        invite.status = "ACCEPTED";
        invite.accepted_membership_id = membershipId;
        invite.accepted_at = new Date().toISOString();
      }
      return;
    }

    if (sql.startsWith("UPDATE staff_memberships SET status=")) {
      const [status, , companyId, membershipId] = values;
      const membership = this.memberships.get(membershipId);
      if (membership?.company_id === companyId) {
        membership.status = status;
        if (status === "REVOKED" || status === "SUSPENDED") {
          for (const assignment of this.assignments.values()) {
            if (assignment.staff_membership_id === membershipId && assignment.status !== "REVOKED") {
              assignment.status = status === "REVOKED" ? "REVOKED" : "SUSPENDED";
            }
          }
        }
      }
      return;
    }

    if (sql.startsWith("INSERT INTO staff_work_assignments ")) {
      const [id, companyId, staffMembershipId, branchId, workArea, dutyRole, idempotencyKey, fingerprint, reason, createdBy] = values;
      this.assignments.set(id, {
        id, company_id: companyId, staff_membership_id: staffMembershipId,
        branch_id: branchId, work_area: workArea, duty_role: dutyRole,
        idempotency_key: idempotencyKey, request_fingerprint: fingerprint,
        reason, created_by: createdBy, status: "ACTIVE",
      });
      return;
    }

    if (sql.startsWith("INSERT INTO ")) {
      this.ignoredWrites.push(sql.slice("INSERT INTO ".length).split(/[ (]/)[0]);
      return;
    }

    if (sql.startsWith("UPDATE ")) {
      this.ignoredWrites.push(sql.slice("UPDATE ".length).split(/[ (]/)[0]);
      return;
    }

    throw new Error("Unexpected D1 batch statement in synthetic workforce acceptance test: " + sql);
  }
}

const identities = {
  "synthetic-owner-token": {
    user_id: "oid-synthetic-founder",
    email: "founder@example.invalid",
    email_verified: true,
  },
  "synthetic-other-token": {
    user_id: "oid-unapproved-person",
    email: "other@example.invalid",
    email_verified: true,
  },
  "synthetic-worker-token": {
    user_id: "oid-synthetic-cashier",
    email: "cashier@example.invalid",
    email_verified: true,
  },
  "synthetic-unverified-token": {
    user_id: "oid-synthetic-unverified",
    email: "unverified@example.invalid",
    email_verified: false,
  },
};

function makeEnvironment() {
  const DB = new WorkforceMemoryD1();
  const deliveredInvitations = [];
  const OID = {
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/auth/verify") {
        const authorization = request.headers.get("authorization") || "";
        const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
        const identity = identities[token];
        if (!identity) return Response.json({ ok: false }, { status: 401 });
        return Response.json({ ok: true, ...identity });
      }
      if (url.pathname === "/internal/notifications/opoint/staff-invitation") {
        const body = await request.clone().json();
        deliveredInvitations.push(body);
        return Response.json({ accepted: true }, { status: 202 });
      }
      return Response.json({ error: "not_found" }, { status: 404 });
    },
  };

  return {
    DB,
    deliveredInvitations,
    env: {
      DB,
      OID,
      OTYAPOINT_BOOTSTRAP_OWNER_ID: {
        async get() { return "oid-synthetic-founder"; },
      },
      OPOINT_INVITE_SERVICE_TOKEN: "synthetic-private-invitation-service-token-32bytes",
      PAYMENT_EXECUTION_ENABLED: "false",
      PROVIDER_EXECUTION_ENABLED: "false",
      AI_ENABLED: "false",
    },
  };
}

function apiRequest(path, token, { method = "GET", body, companyId, branchId, idempotencyKey } = {}) {
  const headers = new Headers({ authorization: "Bearer " + token });
  if (body !== undefined) headers.set("content-type", "application/json");
  if (companyId) headers.set("x-company-id", companyId);
  if (branchId) headers.set("x-branch-id", branchId);
  if (idempotencyKey) headers.set("idempotency-key", idempotencyKey);
  return new Request("https://opoint.synthetic" + path, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function jsonResponse(response) {
  return { status: response.status, body: await response.json() };
}

test("synthetic OID-to-Opoint first-owner and workforce lifecycle is enforced end to end", async () => {
  const fixture = makeEnvironment();
  const { env, DB, deliveredInvitations } = fixture;

  const unauthorizedBootstrap = await worker.fetch(apiRequest("/v1/companies", "synthetic-other-token", {
    method: "POST",
    body: {
      displayName: COMPANY_NAME,
      legalName: "Synthetic Otya Limited",
      branchName: "Main branch",
      ownerName: "Synthetic Founder",
    },
    idempotencyKey: COMPANY_IDEMPOTENCY,
  }), env);
  assert.equal(unauthorizedBootstrap.status, 403);
  assert.deepEqual(await unauthorizedBootstrap.json(), { error: "owner_bootstrap_not_authorized" });
  assert.equal(DB.companies.size, 0, "an unapproved verified identity must not create a company");

  const bootstrap = await worker.fetch(apiRequest("/v1/companies", "synthetic-owner-token", {
    method: "POST",
    body: {
      displayName: COMPANY_NAME,
      legalName: "Synthetic Otya Limited",
      branchName: "Main branch",
      ownerName: "Synthetic Founder",
    },
    idempotencyKey: COMPANY_IDEMPOTENCY,
  }), env);
  const created = await jsonResponse(bootstrap);
  assert.equal(created.status, 201);
  const companyId = created.body.data.company.id;
  const branchId = created.body.data.branch.id;
  const ownerMembershipId = created.body.data.membership.id;
  assert.equal(created.body.data.company.status, "SETUP");
  assert.equal(created.body.data.company.currency, "UGX");
  assert.equal(created.body.data.company.countryCode, "UG");
  assert.equal(created.body.data.membership.role, "OWNER");
  assert.equal(created.body.data.membership.status, "ACTIVE");
  assert.equal(DB.companies.get(companyId).status, "SETUP");
  assert.equal(DB.memberships.get(ownerMembershipId).identity_subject, "oid-synthetic-founder");

  const ownerSession = await worker.fetch(apiRequest("/v1/me", "synthetic-owner-token"), env);
  const ownerSessionBody = await ownerSession.json();
  assert.equal(ownerSession.status, 200);
  assert.equal(ownerSessionBody.data.memberships.length, 1);
  assert.equal(ownerSessionBody.data.memberships[0].role_key, "OWNER");

  const setupReadiness = await worker.fetch(apiRequest("/v1/governance/activation-readiness", "synthetic-owner-token", {
    companyId,
  }), env);
  const setupReadinessBody = await setupReadiness.json();
  assert.equal(setupReadiness.status, 200);
  assert.equal(setupReadinessBody.data.companyStatus, "SETUP");
  assert.equal(setupReadinessBody.data.readyToActivate, false);
  assert.ok(setupReadinessBody.data.blockers.some(item => item.code === "LEGAL_PROFILE_REQUIRED"));

  const blockedSetupWrite = await worker.fetch(apiRequest("/v1/products", "synthetic-owner-token", {
    method: "POST",
    companyId,
    branchId,
    body: { sku: "SYNTH-001", name: "Synthetic test product", costAmount: 1000, sellingAmount: 1500 },
  }), env);
  assert.equal(blockedSetupWrite.status, 423);
  assert.deepEqual((await blockedSetupWrite.json()).error, "company_setup_incomplete");

  const profileUpdate = await worker.fetch(apiRequest("/v1/governance/legal-profile", "synthetic-owner-token", {
    method: "PUT",
    companyId,
    body: {
      registeredName: "Synthetic Otya Limited",
      legalForm: "OTHER",
      jurisdictionCode: "UG",
      incorporationStatus: "NOT_REGISTERED",
      uraRegistrationStatus: "NOT_APPLICABLE",
      pdpoRegistrationStatus: "NOT_APPLICABLE",
    },
  }), env);
  assert.equal(profileUpdate.status, 200);
  assert.equal(DB.legalProfile.registered_name, "Synthetic Otya Limited");

  const readyToActivate = await worker.fetch(apiRequest("/v1/governance/activation-readiness", "synthetic-owner-token", {
    companyId,
  }), env);
  const readinessBody = await readyToActivate.json();
  assert.equal(readyToActivate.status, 200);
  assert.equal(readinessBody.data.companyStatus, "SETUP");
  assert.equal(readinessBody.data.readyToActivate, true);
  assert.deepEqual(readinessBody.data.blockers, []);

  const invitationResponse = await worker.fetch(apiRequest("/v1/staff/invitations", "synthetic-owner-token", {
    method: "POST",
    companyId,
    body: {
      email: "Cashier@example.invalid",
      displayName: "Synthetic Cashier",
      roleKey: "CASHIER",
      branchId,
    },
  }), env);
  const invitation = await jsonResponse(invitationResponse);
  assert.equal(invitation.status, 201);
  assert.equal(invitation.body.data.status, "PENDING");
  assert.equal(invitation.body.data.deliveryStatus, "SENT");
  assert.equal(invitation.body.data.email, "cashier@example.invalid");
  assert.equal(deliveredInvitations.length, 1);
  assert.equal(deliveredInvitations[0].email, "cashier@example.invalid");
  assert.equal(deliveredInvitations[0].role, "CASHIER");
  const invitationToken = deliveredInvitations[0].token;
  assert.match(invitationToken, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(invitation.body).includes(invitationToken), false);
  const storedInvitation = [...DB.invitations.values()][0];
  assert.notEqual(storedInvitation.token_digest, invitationToken);
  assert.equal(storedInvitation.delivery_status, "SENT");

  const unverifiedAcceptance = await worker.fetch(apiRequest("/v1/staff/invitations/accept", "synthetic-unverified-token", {
    method: "POST",
    body: { token: invitationToken },
  }), env);
  assert.equal(unverifiedAcceptance.status, 403);
  assert.deepEqual((await unverifiedAcceptance.json()).error, "verified_account_email_required");
  assert.equal(DB.memberships.size, 1, "unverified identities must not create memberships");

  const employeeAcceptance = await worker.fetch(apiRequest("/v1/staff/invitations/accept", "synthetic-worker-token", {
    method: "POST",
    body: { token: invitationToken },
  }), env);
  const accepted = await jsonResponse(employeeAcceptance);
  assert.equal(accepted.status, 201);
  const employeeMembershipId = accepted.body.data.membershipId;
  assert.equal(accepted.body.data.status, "PENDING");
  assert.equal(accepted.body.data.roleKey, "CASHIER");
  assert.equal(DB.memberships.get(employeeMembershipId).status, "PENDING");
  assert.equal(DB.invitations.get(storedInvitation.id).status, "ACCEPTED");

  const pending = await worker.fetch(apiRequest("/v1/me/pending-memberships", "synthetic-worker-token"), env);
  const pendingBody = await pending.json();
  assert.equal(pending.status, 200);
  assert.equal(pendingBody.data.length, 1);
  assert.equal(pendingBody.data[0].membership_id, employeeMembershipId);
  assert.equal(pendingBody.data[0].status, "PENDING");

  const blockedBeforeApproval = await worker.fetch(apiRequest("/v1/products", "synthetic-worker-token", {
    companyId,
    branchId,
  }), env);
  assert.equal(blockedBeforeApproval.status, 403);
  assert.deepEqual((await blockedBeforeApproval.json()).error, "company_access_denied");

  const activated = await worker.fetch(apiRequest("/v1/staff/" + employeeMembershipId + "/status", "synthetic-owner-token", {
    method: "POST",
    companyId,
    body: { status: "ACTIVE", reason: "Owner approved the verified employee" },
  }), env);
  const activation = await jsonResponse(activated);
  assert.equal(activation.status, 200);
  assert.equal(activation.body.data.status, "ACTIVE");
  assert.equal(DB.memberships.get(employeeMembershipId).status, "ACTIVE");

  const employeeSession = await worker.fetch(apiRequest("/v1/me", "synthetic-worker-token"), env);
  const employeeSessionBody = await employeeSession.json();
  assert.equal(employeeSession.status, 200);
  assert.equal(employeeSessionBody.data.memberships.length, 1);
  assert.equal(employeeSessionBody.data.memberships[0].role_key, "CASHIER");

  const employeeCannotActivate = await worker.fetch(apiRequest("/v1/governance/activate-company", "synthetic-worker-token", {
    method: "POST",
    companyId,
    body: { confirmation: "ACTIVATE", reason: "Synthetic attempt to bypass owner activation" },
  }), env);
  assert.equal(employeeCannotActivate.status, 403);
  assert.deepEqual((await employeeCannotActivate.json()).error, "governance_access_denied");

  const governanceActivation = await worker.fetch(apiRequest("/v1/governance/activate-company", "synthetic-owner-token", {
    method: "POST",
    companyId,
    body: { confirmation: "ACTIVATE", reason: "Synthetic governance checks completed" },
  }), env);
  const activationBody = await jsonResponse(governanceActivation);
  assert.equal(governanceActivation.status, 200);
  assert.equal(activationBody.body.data.status, "ACTIVE");
  assert.equal(DB.companies.get(companyId).status, "ACTIVE");

  const blockedWithoutAssignment = await worker.fetch(apiRequest("/v1/products", "synthetic-worker-token", {
    companyId,
    branchId,
  }), env);
  assert.equal(blockedWithoutAssignment.status, 403);
  assert.deepEqual((await blockedWithoutAssignment.json()).error, "work_area_assignment_required");

  const assignmentResponse = await worker.fetch(apiRequest("/v1/staff/work-assignments", "synthetic-owner-token", {
    method: "POST",
    companyId,
    idempotencyKey: ASSIGNMENT_IDEMPOTENCY,
    body: {
      staffMembershipId: employeeMembershipId,
      branchId,
      workArea: "RETAIL",
      dutyRole: "OPERATOR",
      reason: "Assign cashier to retail operations",
    },
  }), env);
  const assignment = await jsonResponse(assignmentResponse);
  assert.equal(assignment.status, 201);
  assert.equal(assignment.body.data.status, "ACTIVE");
  assert.equal(assignment.body.data.workArea, "RETAIL");
  assert.equal(DB.assignments.size, 1);
  const assignmentId = assignment.body.data.id;

  const allowedRetail = await worker.fetch(apiRequest("/v1/products", "synthetic-worker-token", {
    companyId,
    branchId,
  }), env);
  assert.equal(allowedRetail.status, 200);
  assert.deepEqual((await allowedRetail.json()).data, []);

  const nowOperationalWrite = await worker.fetch(apiRequest("/v1/products", "synthetic-owner-token", {
    method: "POST",
    companyId,
    branchId,
    body: { sku: "SYNTH-001", name: "Synthetic test product", costAmount: 1000, sellingAmount: 1500 },
  }), env);
  assert.equal(nowOperationalWrite.status, 201);

  const deniedOtherBranch = await worker.fetch(apiRequest("/v1/products", "synthetic-worker-token", {
    companyId,
    branchId: "synthetic-other-branch",
  }), env);
  assert.equal(deniedOtherBranch.status, 403);
  assert.deepEqual((await deniedOtherBranch.json()).error, "branch_access_denied");

  const revoked = await worker.fetch(apiRequest("/v1/staff/" + employeeMembershipId + "/status", "synthetic-owner-token", {
    method: "POST",
    companyId,
    body: { status: "REVOKED", reason: "Synthetic access review completed" },
  }), env);
  const revocation = await jsonResponse(revoked);
  assert.equal(revocation.status, 200);
  assert.equal(revocation.body.data.status, "REVOKED");
  assert.equal(DB.memberships.get(employeeMembershipId).status, "REVOKED");
  assert.equal(DB.assignments.get(assignmentId).status, "REVOKED", "revoking a membership must cascade to its work assignments");

  const deniedAfterRevocation = await worker.fetch(apiRequest("/v1/products", "synthetic-worker-token", {
    companyId,
    branchId,
  }), env);
  assert.equal(deniedAfterRevocation.status, 403);
  assert.deepEqual((await deniedAfterRevocation.json()).error, "company_access_denied");

  const finalSession = await worker.fetch(apiRequest("/v1/me", "synthetic-worker-token"), env);
  assert.equal(finalSession.status, 200);
  assert.equal((await finalSession.json()).data.memberships.length, 0);

  const reusedInvitation = await worker.fetch(apiRequest("/v1/staff/invitations/accept", "synthetic-worker-token", {
    method: "POST",
    body: { token: invitationToken },
  }), env);
  assert.equal(reusedInvitation.status, 404);
  assert.deepEqual((await reusedInvitation.json()).error, "invitation_not_found_or_used");

  assert.ok(DB.batches.length >= 6, "bootstrap, invitation, acceptance, activation, assignment and revocation should be durable batch operations");
  assert.equal(env.PAYMENT_EXECUTION_ENABLED, "false");
  assert.equal(env.PROVIDER_EXECUTION_ENABLED, "false");
  assert.equal(env.AI_ENABLED, "false");
});
