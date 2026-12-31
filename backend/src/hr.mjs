import { readJsonObject as readBody } from "./http-input.mjs";
import { accountEventOutboxInsert } from "./staff-invitations.mjs";

const HR_ROLES = new Set(["OWNER", "ADMIN"]);
const EMPLOYMENT_TYPES = new Set(["PERMANENT", "FIXED_TERM", "CASUAL", "CONTRACTOR", "INTERN"]);
const EMPLOYMENT_STATUSES = new Set(["PREBOARDING", "ACTIVE", "ON_LEAVE", "SUSPENDED", "TERMINATED"]);
const ASSIGNMENT_TYPES = new Set(["PRIMARY", "SECONDARY", "TEMPORARY", "ACTING"]);
const ASSIGNMENT_STATUSES = new Set(["PENDING", "ACTIVE", "SUSPENDED", "ENDED"]);
const EMPLOYEE_DOCUMENT_TYPES = new Set([
  "EMPLOYMENT_CONTRACT", "OFFER_LETTER", "CV", "QUALIFICATION", "IDENTITY_DOCUMENT",
  "WORK_PERMIT", "POLICY_ACKNOWLEDGEMENT", "PERFORMANCE_REVIEW", "DISCIPLINARY_RECORD",
  "LEAVE_APPROVAL", "EXIT_DOCUMENT", "OTHER",
]);
const CLASSIFICATION_RANK = new Map([["INTERNAL", 1], ["CONFIDENTIAL", 2], ["RESTRICTED", 3]]);
const EMPLOYMENT_TRANSITIONS = {
  PREBOARDING: new Set(["ACTIVE", "SUSPENDED", "TERMINATED"]),
  ACTIVE: new Set(["ON_LEAVE", "SUSPENDED", "TERMINATED"]),
  ON_LEAVE: new Set(["ACTIVE", "SUSPENDED", "TERMINATED"]),
  SUSPENDED: new Set(["ACTIVE", "ON_LEAVE", "TERMINATED"]),
  TERMINATED: new Set(),
};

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
function safeId(value) {
  return typeof value === "string" && /^[A-Za-z0-9._:-]{1,80}$/.test(value);
}
function dateOnly(value, optional = true) {
  if (value === null || value === undefined || value === "") return optional ? null : undefined;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const parsed = new Date(value + "T00:00:00.000Z");
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value ? undefined : value;
}
function dateTime(value, fallbackNow = false) {
  if (value === undefined || value === null || value === "") return fallbackNow ? new Date().toISOString() : null;
  if (typeof value !== "string" || value.length > 40) return undefined;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toISOString();
}
function reasonText(body) {
  const reason = clean(body?.reason, 300);
  return reason.length >= 4 ? reason : "";
}
function audit(env, companyId, actorId, action, entityType, entityId, requestId, before, after) {
  return env.DB.prepare(
    "INSERT INTO audit_events (id,company_id,actor_id,action,entity_type,entity_id,request_id,before_state_json,after_state_json) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
  ).bind(
    crypto.randomUUID(), companyId, actorId, action, entityType, entityId, requestId,
    before ? JSON.stringify(before) : null,
    after ? JSON.stringify(after) : null,
  );
}
function validWorkEmail(value) {
  if (value === null || value === undefined || value === "") return null;
  const email = clean(value, 254).toLowerCase();
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) ? email : undefined;
}
function validWorkPhone(value) {
  if (value === null || value === undefined || value === "") return null;
  const phone = clean(value, 30);
  return /^[+0-9 ()-]{7,24}$/.test(phone) ? phone : undefined;
}

export async function handleHrRoutes(request, env, identity, membership, url, requestId) {
  if (!url.pathname.startsWith("/v1/hr/")) return null;
  if (!env?.DB?.prepare) return json({ error: "database_unavailable", requestId }, 503, requestId);
  if (!HR_ROLES.has(membership?.role_key)) return json({ error: "hr_management_owner_admin_required", requestId }, 403, requestId);

  const companyId = membership.company_id;
  const actorId = identity.userId;

  if (request.method === "GET" && url.pathname === "/v1/hr/summary") {
    const [profiles, assignments, docs] = await Promise.all([
      env.DB.prepare(
        "SELECT COUNT(*) AS total,SUM(CASE WHEN employment_status='PREBOARDING' THEN 1 ELSE 0 END) AS preboarding,SUM(CASE WHEN employment_status='ACTIVE' THEN 1 ELSE 0 END) AS active,SUM(CASE WHEN employment_status='ON_LEAVE' THEN 1 ELSE 0 END) AS on_leave,SUM(CASE WHEN employment_status='SUSPENDED' THEN 1 ELSE 0 END) AS suspended,SUM(CASE WHEN employment_status='TERMINATED' THEN 1 ELSE 0 END) AS terminated FROM employee_profiles WHERE company_id=?1",
      ).bind(companyId).first(),
      env.DB.prepare(
        "SELECT COUNT(*) AS total,SUM(CASE WHEN status='ACTIVE' THEN 1 ELSE 0 END) AS active,SUM(CASE WHEN status='SUSPENDED' THEN 1 ELSE 0 END) AS suspended FROM employee_assignments WHERE company_id=?1",
      ).bind(companyId).first(),
      env.DB.prepare(
        "SELECT COUNT(*) AS total,SUM(CASE WHEN document_status='ACTIVE' THEN 1 ELSE 0 END) AS active,SUM(CASE WHEN expires_at IS NOT NULL AND date(expires_at)<date('now') AND document_status='ACTIVE' THEN 1 ELSE 0 END) AS expired FROM employee_documents WHERE company_id=?1",
      ).bind(companyId).first(),
    ]);
    return json({
      data: {
        employees: {
          total: Number(profiles?.total ?? 0),
          preboarding: Number(profiles?.preboarding ?? 0),
          active: Number(profiles?.active ?? 0),
          onLeave: Number(profiles?.on_leave ?? 0),
          suspended: Number(profiles?.suspended ?? 0),
          terminated: Number(profiles?.terminated ?? 0),
        },
        assignments: {
          total: Number(assignments?.total ?? 0),
          active: Number(assignments?.active ?? 0),
          suspended: Number(assignments?.suspended ?? 0),
        },
        documents: {
          total: Number(docs?.total ?? 0),
          active: Number(docs?.active ?? 0),
          expired: Number(docs?.expired ?? 0),
        },
      },
      requestId,
    }, 200, requestId);
  }

  if (request.method === "GET" && url.pathname === "/v1/hr/reference-data") {
    const [departments, positions, branches, eligibleStaff] = await Promise.all([
      env.DB.prepare(
        "SELECT id,department_code,name,status FROM departments WHERE company_id=?1 ORDER BY name LIMIT 200",
      ).bind(companyId).all(),
      env.DB.prepare(
        "SELECT jp.id,jp.department_id,d.name AS department_name,jp.position_code,jp.title,jp.status FROM job_positions jp LEFT JOIN departments d ON d.company_id=jp.company_id AND d.id=jp.department_id WHERE jp.company_id=?1 ORDER BY jp.title LIMIT 300",
      ).bind(companyId).all(),
      env.DB.prepare(
        "SELECT id,branch_code,name,status FROM branches WHERE company_id=?1 ORDER BY name LIMIT 100",
      ).bind(companyId).all(),
      env.DB.prepare(
        "SELECT sm.id AS staff_membership_id,sm.display_name,sm.email,sm.role_key,sm.status FROM staff_memberships sm LEFT JOIN employee_profiles ep ON ep.company_id=sm.company_id AND ep.staff_membership_id=sm.id WHERE sm.company_id=?1 AND sm.status IN ('ACTIVE','PENDING') AND ep.id IS NULL ORDER BY sm.display_name LIMIT 300",
      ).bind(companyId).all(),
    ]);
    return json({
      data: {
        departments: departments.results ?? [],
        positions: positions.results ?? [],
        branches: branches.results ?? [],
        eligibleStaff: eligibleStaff.results ?? [],
      },
      requestId,
    }, 200, requestId);
  }

  if (request.method === "GET" && url.pathname === "/v1/hr/employees") {
    const status = clean(url.searchParams.get("status"), 24).toUpperCase();
    if (status && !EMPLOYMENT_STATUSES.has(status)) return json({ error: "invalid_employment_status_filter", requestId }, 400, requestId);
    const rows = await env.DB.prepare(
      "SELECT ep.id,ep.staff_membership_id,ep.employee_number,ep.employment_type,ep.employment_status,ep.hire_date,ep.end_date,ep.work_phone,ep.work_email,ep.notes,sm.display_name,sm.email AS account_email,sm.role_key,sm.status AS membership_status,ea.id AS primary_assignment_id,ea.assignment_type,ea.status AS assignment_status,ea.branch_id,b.name AS branch_name,ea.department_id,d.name AS department_name,ea.position_id,jp.title AS position_title,ea.starts_at,ea.ends_at FROM employee_profiles ep JOIN staff_memberships sm ON sm.company_id=ep.company_id AND sm.id=ep.staff_membership_id LEFT JOIN employee_assignments ea ON ea.id=(SELECT ea2.id FROM employee_assignments ea2 WHERE ea2.company_id=ep.company_id AND ea2.employee_profile_id=ep.id AND ea2.status IN ('ACTIVE','PENDING','SUSPENDED') AND (ea2.ends_at IS NULL OR datetime(ea2.ends_at)>CURRENT_TIMESTAMP) ORDER BY CASE WHEN ea2.assignment_type='PRIMARY' THEN 0 ELSE 1 END,ea2.starts_at DESC LIMIT 1) LEFT JOIN branches b ON b.company_id=ea.company_id AND b.id=ea.branch_id LEFT JOIN departments d ON d.company_id=ea.company_id AND d.id=ea.department_id LEFT JOIN job_positions jp ON jp.company_id=ea.company_id AND jp.id=ea.position_id WHERE ep.company_id=?1 AND (?2='' OR ep.employment_status=?2) ORDER BY CASE ep.employment_status WHEN 'ACTIVE' THEN 0 WHEN 'PREBOARDING' THEN 1 WHEN 'ON_LEAVE' THEN 2 WHEN 'SUSPENDED' THEN 3 ELSE 4 END,sm.display_name LIMIT 300",
    ).bind(companyId, status).all();
    return json({ data: rows.results ?? [], requestId }, 200, requestId);
  }

  if (request.method === "POST" && url.pathname === "/v1/hr/employees") {
    const parsed = await readBody(request, 8_192);
    if (parsed.error) return json({ error: parsed.error, requestId }, parsed.status, requestId);
    const body = parsed.value;
    const staffMembershipId = clean(body.staffMembershipId, 80);
    const employeeNumber = clean(body.employeeNumber, 32).toUpperCase();
    const employmentType = clean(body.employmentType || "PERMANENT", 24).toUpperCase();
    const hireDate = dateOnly(body.hireDate);
    const workPhone = validWorkPhone(body.workPhone);
    const workEmail = validWorkEmail(body.workEmail);
    const notes = clean(body.notes, 1_000) || null;
    const reason = reasonText(body);
    if (!safeId(staffMembershipId) || !/^[A-Z0-9][A-Z0-9._-]{1,31}$/.test(employeeNumber)
      || !EMPLOYMENT_TYPES.has(employmentType) || !reason) {
      return json({ error: "employee_profile_fields_invalid", requestId }, 400, requestId);
    }
    if (body.hireDate !== undefined && hireDate === undefined) return json({ error: "invalid_hire_date", requestId }, 400, requestId);
    if (workPhone === undefined || workEmail === undefined) return json({ error: "invalid_work_contact", requestId }, 400, requestId);
    const staff = await env.DB.prepare(
      "SELECT id,status,role_key,display_name,identity_subject FROM staff_memberships WHERE company_id=?1 AND id=?2 LIMIT 1",
    ).bind(companyId, staffMembershipId).first();
    if (!staff || !["ACTIVE", "PENDING"].includes(staff.status)) {
      return json({ error: "active_or_pending_company_membership_required", requestId }, 409, requestId);
    }
    if (membership.role_key !== "OWNER" && ["OWNER","ADMIN"].includes(staff.role_key)) return json({ error: "owner_required_for_privileged_employee", requestId }, 403, requestId);
    const existing = await env.DB.prepare(
      "SELECT id FROM employee_profiles WHERE company_id=?1 AND staff_membership_id=?2 LIMIT 1",
    ).bind(companyId, staffMembershipId).first();
    if (existing) return json({ error: "employee_profile_already_exists", requestId }, 409, requestId);
    const id = crypto.randomUUID();
    try {
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO employee_profiles (id,company_id,staff_membership_id,employee_number,employment_type,employment_status,hire_date,work_phone,work_email,notes) VALUES (?1,?2,?3,?4,?5,'PREBOARDING',?6,?7,?8,?9)",
        ).bind(id, companyId, staffMembershipId, employeeNumber, employmentType, hireDate, workPhone, workEmail, notes),
        audit(env, companyId, actorId, "HR_EMPLOYEE_PROFILE_CREATED", "EMPLOYEE_PROFILE", id, requestId, null, {
          employeeNumber,
          employmentType,
          employmentStatus: "PREBOARDING",
          staffMembershipId,
          reason,
        }),
      ]);
      return json({
        data: { id, staffMembershipId, employeeNumber, employmentType, employmentStatus: "PREBOARDING" },
        requestId,
      }, 201, requestId);
    } catch (error) {
      console.error("[opoint/hr] employee profile create failed", { type: error?.name || "Error" });
      return json({ error: "employee_profile_creation_failed", requestId }, 409, requestId);
    }
  }

  const employeeMatch = url.pathname.match(/^\/v1\/hr\/employees\/([A-Za-z0-9._:-]{1,80})$/);
  if (employeeMatch && request.method === "PATCH") {
    const parsed = await readBody(request, 8_192);
    if (parsed.error) return json({ error: parsed.error, requestId }, parsed.status, requestId);
    const body = parsed.value;
    const employeeId = employeeMatch[1];
    const reason = reasonText(body);
    if (!reason) return json({ error: "reason_required", requestId }, 400, requestId);
    const current = await env.DB.prepare(
      "SELECT ep.*,sm.status AS membership_status,sm.role_key,sm.identity_subject FROM employee_profiles ep JOIN staff_memberships sm ON sm.company_id=ep.company_id AND sm.id=ep.staff_membership_id WHERE ep.company_id=?1 AND ep.id=?2 LIMIT 1",
    ).bind(companyId, employeeId).first();
    if (!current) return json({ error: "employee_profile_not_found", requestId }, 404, requestId);
    if (membership.role_key !== "OWNER" && ["OWNER","ADMIN"].includes(current.role_key)) return json({ error: "owner_required_for_privileged_employee", requestId }, 403, requestId);
    if (current.identity_subject === actorId && ["SUSPENDED","ON_LEAVE","TERMINATED"].includes(clean(body.employmentStatus, 24).toUpperCase())) return json({ error: "self_employment_status_change_forbidden", requestId }, 403, requestId);
    const nextStatus = body.employmentStatus === undefined
      ? current.employment_status : clean(body.employmentStatus, 24).toUpperCase();
    const employmentType = body.employmentType === undefined
      ? current.employment_type : clean(body.employmentType, 24).toUpperCase();
    const hireDate = body.hireDate === undefined ? current.hire_date : dateOnly(body.hireDate);
    const endDate = body.endDate === undefined ? current.end_date : dateOnly(body.endDate);
    const workPhone = body.workPhone === undefined ? current.work_phone : validWorkPhone(body.workPhone);
    const workEmail = body.workEmail === undefined ? current.work_email : validWorkEmail(body.workEmail);
    const notes = body.notes === undefined ? current.notes : (clean(body.notes, 1_000) || null);

    if (!EMPLOYMENT_STATUSES.has(nextStatus) || !EMPLOYMENT_TYPES.has(employmentType)) {
      return json({ error: "invalid_employment_state", requestId }, 400, requestId);
    }
    if ((body.hireDate !== undefined && hireDate === undefined) || (body.endDate !== undefined && endDate === undefined)) {
      return json({ error: "invalid_employment_date", requestId }, 400, requestId);
    }
    if (workPhone === undefined || workEmail === undefined) return json({ error: "invalid_work_contact", requestId }, 400, requestId);
    if (!EMPLOYMENT_TRANSITIONS[current.employment_status]?.has(nextStatus) && current.employment_status !== nextStatus) {
      return json({ error: "employment_status_transition_not_allowed", requestId }, 409, requestId);
    }
    // Existing suspended employment is reviewed first; membership is restored separately.
    const reviewedReturn = ["SUSPENDED", "ON_LEAVE", "ACTIVE"].includes(current.employment_status) && current.membership_status === "SUSPENDED";
    if (nextStatus === "ACTIVE" && (!hireDate || (current.membership_status !== "ACTIVE" && !reviewedReturn))) {
      return json({ error: "active_employment_requires_hire_date_and_active_membership", requestId }, 409, requestId);
    }
    if (nextStatus === "TERMINATED") {
      const finalDate = endDate || new Date().toISOString().slice(0, 10);
      if (hireDate && finalDate < hireDate) return json({ error: "termination_date_before_hire_date", requestId }, 400, requestId);
      if (current.role_key === "OWNER") return json({ error: "owner_membership_transfer_required", requestId }, 409, requestId);
    } else if (endDate) {
      return json({ error: "end_date_reserved_for_termination", requestId }, 400, requestId);
    }
    if (["SUSPENDED", "ON_LEAVE", "TERMINATED"].includes(nextStatus) && current.role_key === "OWNER") {
      return json({ error: "owner_membership_transfer_required", requestId }, 409, requestId);
    }

    const previous = {
      employmentStatus: current.employment_status,
      employmentType: current.employment_type,
      hireDate: current.hire_date,
      endDate: current.end_date,
      membershipStatus: current.membership_status,
    };
    const finalEndDate = nextStatus === "TERMINATED"
      ? (endDate || new Date().toISOString().slice(0, 10))
      : endDate;
    const after = {
      employmentStatus: nextStatus,
      employmentType,
      hireDate,
      endDate: finalEndDate,
    };
    const statements = [
      env.DB.prepare(
        "UPDATE employee_profiles SET employment_type=?1,employment_status=?2,hire_date=?3,end_date=?4,work_phone=?5,work_email=?6,notes=?7,updated_at=CURRENT_TIMESTAMP WHERE company_id=?8 AND id=?9",
      ).bind(employmentType, nextStatus, hireDate, finalEndDate, workPhone, workEmail, notes, companyId, employeeId),
    ];

    if (nextStatus === "ON_LEAVE" || nextStatus === "SUSPENDED") {
      statements.push(env.DB.prepare(
        "UPDATE employee_assignments SET status='SUSPENDED' WHERE company_id=?1 AND employee_profile_id=?2 AND status='ACTIVE'",
      ).bind(companyId, employeeId));
      if (nextStatus === "SUSPENDED" && ["ACTIVE","PENDING"].includes(current.membership_status)) {
        statements.push(env.DB.prepare(
          "UPDATE staff_memberships SET status='SUSPENDED',last_updated_by=?1 WHERE company_id=?2 AND id=?3 AND status=?4",
        ).bind(actorId, companyId, current.staff_membership_id, current.membership_status));
        statements.push(env.DB.prepare(
          "INSERT INTO staff_membership_events (id,company_id,staff_membership_id,event_type,previous_status,new_status,actor_id,reason) VALUES (?1,?2,?3,'SUSPENDED',?4,'SUSPENDED',?5,?6)",
        ).bind(crypto.randomUUID(), companyId, current.staff_membership_id, current.membership_status, actorId, "Employment suspended: " + reason));
        statements.push(accountEventOutboxInsert(env, companyId, current.staff_membership_id, {
          identitySubject: current.identity_subject, eventKey: "hr-membership:" + employeeId + ":suspended:" + requestId,
          eventType: "MEMBERSHIP_SUSPENDED", role: current.role_key, status: "SUSPENDED", companyName: "Otya",
        }));
      }
    }
    if (nextStatus === "TERMINATED") {
      statements.push(env.DB.prepare(
        "UPDATE employee_assignments SET status='ENDED',ends_at=COALESCE(ends_at,CURRENT_TIMESTAMP) WHERE company_id=?1 AND employee_profile_id=?2 AND status IN ('PENDING','ACTIVE','SUSPENDED')",
      ).bind(companyId, employeeId));
      if (current.membership_status !== "REVOKED") {
        statements.push(env.DB.prepare(
          "UPDATE staff_memberships SET status='REVOKED',last_updated_by=?1 WHERE company_id=?2 AND id=?3 AND status IN ('ACTIVE','SUSPENDED','PENDING')",
        ).bind(actorId, companyId, current.staff_membership_id));
        statements.push(env.DB.prepare(
          "INSERT INTO staff_membership_events (id,company_id,staff_membership_id,event_type,previous_status,new_status,actor_id,reason) VALUES (?1,?2,?3,'REVOKED',?4,'REVOKED',?5,?6)",
        ).bind(crypto.randomUUID(), companyId, current.staff_membership_id, current.membership_status, actorId, "Employment terminated: " + reason));
        statements.push(accountEventOutboxInsert(env, companyId, current.staff_membership_id, {
          identitySubject: current.identity_subject, eventKey: "hr-membership:" + employeeId + ":revoked:" + requestId,
          eventType: "MEMBERSHIP_REVOKED", role: current.role_key, status: "REVOKED", companyName: "Otya",
        }));
      }
    }
    statements.push(audit(env, companyId, actorId, "HR_EMPLOYMENT_STATUS_CHANGED", "EMPLOYEE_PROFILE", employeeId, requestId, previous, { ...after, reason }));
    try {
      await env.DB.batch(statements);
      return json({
        data: {
          id: employeeId,
          ...after,
          membershipAccess: nextStatus === "TERMINATED" ? "REVOKED"
            : nextStatus === "SUSPENDED" && ["ACTIVE","PENDING"].includes(current.membership_status) ? "SUSPENDED"
            : current.membership_status,
          accessNote: nextStatus === "ON_LEAVE"
            ? "Work assignments are suspended; account access remains governed separately."
            : nextStatus === "TERMINATED"
              ? "Atlas membership access and active assignments were revoked."
              : nextStatus === "SUSPENDED"
                ? "Account access and work assignments were suspended."
                : nextStatus === "ACTIVE" && current.membership_status === "SUSPENDED"
                  ? "Employment is active; a separate Owner/Admin access review is required before account access resumes."
                  : "Employment status updated.",
        },
        requestId,
      }, 200, requestId);
    } catch (error) {
      console.error("[opoint/hr] employee status update failed", { type: error?.name || "Error" });
      return json({ error: "employee_status_update_failed", requestId }, 409, requestId);
    }
  }

  const employeeAssignmentsMatch = url.pathname.match(/^\/v1\/hr\/employees\/([A-Za-z0-9._:-]{1,80})\/assignments$/);
  if (employeeAssignmentsMatch && request.method === "GET") {
    const employeeId = employeeAssignmentsMatch[1];
    const rows = await env.DB.prepare(
      "SELECT ea.id,ea.branch_id,b.name AS branch_name,ea.department_id,d.name AS department_name,ea.position_id,jp.title AS position_title,ea.assignment_type,ea.starts_at,ea.ends_at,ea.status,ea.created_by,ea.created_at FROM employee_assignments ea LEFT JOIN branches b ON b.company_id=ea.company_id AND b.id=ea.branch_id LEFT JOIN departments d ON d.company_id=ea.company_id AND d.id=ea.department_id LEFT JOIN job_positions jp ON jp.company_id=ea.company_id AND jp.id=ea.position_id WHERE ea.company_id=?1 AND ea.employee_profile_id=?2 ORDER BY ea.starts_at DESC LIMIT 100",
    ).bind(companyId, employeeId).all();
    return json({ data: rows.results ?? [], requestId }, 200, requestId);
  }

  if (employeeAssignmentsMatch && request.method === "POST") {
    const employeeId = employeeAssignmentsMatch[1];
    const parsed = await readBody(request, 8_192);
    if (parsed.error) return json({ error: parsed.error, requestId }, parsed.status, requestId);
    const body = parsed.value;
    const branchId = clean(body.branchId, 80);
    const departmentId = body.departmentId ? clean(body.departmentId, 80) : null;
    const positionId = body.positionId ? clean(body.positionId, 80) : null;
    const assignmentType = clean(body.assignmentType || "PRIMARY", 16).toUpperCase();
    const startsAt = dateTime(body.startsAt, true);
    const endsAt = dateTime(body.endsAt);
    const reason = reasonText(body);
    if (!safeId(branchId) || (departmentId && !safeId(departmentId)) || (positionId && !safeId(positionId))
      || !ASSIGNMENT_TYPES.has(assignmentType) || !reason || startsAt === undefined || endsAt === undefined) {
      return json({ error: "employee_assignment_fields_invalid", requestId }, 400, requestId);
    }
    if (endsAt && endsAt < startsAt) return json({ error: "assignment_end_before_start", requestId }, 400, requestId);
    if (endsAt && new Date(endsAt).getTime() <= Date.now()) return json({ error: "active_assignment_end_must_be_future", requestId }, 400, requestId);
    if (new Date(startsAt).getTime() > Date.now()) return json({ error: "future_assignments_not_yet_supported", requestId }, 400, requestId);
    const employee = await env.DB.prepare(
      "SELECT ep.id,ep.employment_status,sm.status AS membership_status FROM employee_profiles ep JOIN staff_memberships sm ON sm.company_id=ep.company_id AND sm.id=ep.staff_membership_id WHERE ep.company_id=?1 AND ep.id=?2 LIMIT 1",
    ).bind(companyId, employeeId).first();
    if (!employee || employee.employment_status !== "ACTIVE" || employee.membership_status !== "ACTIVE") {
      return json({ error: "active_employment_and_membership_required", requestId }, 409, requestId);
    }
    const branch = await env.DB.prepare(
      "SELECT id FROM branches WHERE company_id=?1 AND id=?2 AND status='ACTIVE' LIMIT 1",
    ).bind(companyId, branchId).first();
    if (!branch) return json({ error: "active_company_branch_required", requestId }, 409, requestId);
    if (departmentId) {
      const department = await env.DB.prepare(
        "SELECT id FROM departments WHERE company_id=?1 AND id=?2 AND status='ACTIVE' LIMIT 1",
      ).bind(companyId, departmentId).first();
      if (!department) return json({ error: "active_department_required", requestId }, 409, requestId);
    }
    if (positionId) {
      const position = await env.DB.prepare(
        "SELECT id,department_id FROM job_positions WHERE company_id=?1 AND id=?2 AND status='ACTIVE' LIMIT 1",
      ).bind(companyId, positionId).first();
      if (!position || (position.department_id && position.department_id !== departmentId)) {
        return json({ error: "active_position_department_mismatch", requestId }, 409, requestId);
      }
    }
    const id = crypto.randomUUID();
    try {
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO employee_assignments (id,company_id,employee_profile_id,branch_id,department_id,position_id,assignment_type,starts_at,ends_at,status,created_by) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,'ACTIVE',?10)",
        ).bind(id, companyId, employeeId, branchId, departmentId, positionId, assignmentType, startsAt, endsAt, actorId),
        audit(env, companyId, actorId, "HR_EMPLOYEE_ASSIGNMENT_CREATED", "EMPLOYEE_ASSIGNMENT", id, requestId, null, {
          employeeId, branchId, departmentId, positionId, assignmentType, startsAt, endsAt, reason,
        }),
      ]);
      return json({ data: { id, employeeId, branchId, departmentId, positionId, assignmentType, startsAt, endsAt, status: "ACTIVE" }, requestId }, 201, requestId);
    } catch (error) {
      console.error("[opoint/hr] assignment create failed", { type: error?.name || "Error" });
      return json({ error: "employee_assignment_creation_failed_or_primary_assignment_exists", requestId }, 409, requestId);
    }
  }

  const assignmentMatch = url.pathname.match(/^\/v1\/hr\/assignments\/([A-Za-z0-9._:-]{1,80})$/);
  if (assignmentMatch && request.method === "PATCH") {
    const assignmentId = assignmentMatch[1];
    const parsed = await readBody(request, 4_096);
    if (parsed.error) return json({ error: parsed.error, requestId }, parsed.status, requestId);
    const status = clean(parsed.value.status, 16).toUpperCase();
    const reason = reasonText(parsed.value);
    if (!ASSIGNMENT_STATUSES.has(status) || !reason) return json({ error: "assignment_status_and_reason_required", requestId }, 400, requestId);
    const current = await env.DB.prepare(
      "SELECT id,employee_profile_id,status,starts_at,ends_at FROM employee_assignments WHERE company_id=?1 AND id=?2 LIMIT 1",
    ).bind(companyId, assignmentId).first();
    if (!current) return json({ error: "employee_assignment_not_found", requestId }, 404, requestId);
    if (current.status === "ENDED" && status !== "ENDED") return json({ error: "ended_assignment_is_terminal", requestId }, 409, requestId);
    if (status === "ACTIVE") {
      const employee = await env.DB.prepare(
        "SELECT ep.employment_status,sm.status AS membership_status FROM employee_profiles ep JOIN staff_memberships sm ON sm.company_id=ep.company_id AND sm.id=ep.staff_membership_id WHERE ep.company_id=?1 AND ep.id=?2 LIMIT 1",
      ).bind(companyId, current.employee_profile_id).first();
      if (employee?.employment_status !== "ACTIVE" || employee?.membership_status !== "ACTIVE") {
        return json({ error: "active_employment_and_membership_required", requestId }, 409, requestId);
      }
    }
    const endAt = status === "ACTIVE" ? null
      : status === "ENDED" ? new Date().toISOString()
      : current.ends_at;
    const before = { status: current.status, endsAt: current.ends_at };
    const after = { status, endsAt: endAt };
    try {
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE employee_assignments SET status=?1,ends_at=?2 WHERE company_id=?3 AND id=?4",
        ).bind(status, endAt, companyId, assignmentId),
        audit(env, companyId, actorId, "HR_EMPLOYEE_ASSIGNMENT_STATUS_CHANGED", "EMPLOYEE_ASSIGNMENT", assignmentId, requestId, before, { ...after, reason }),
      ]);
      return json({ data: { id: assignmentId, ...after }, requestId }, 200, requestId);
    } catch (error) {
      console.error("[opoint/hr] assignment status update failed", { type: error?.name || "Error" });
      return json({ error: "employee_assignment_update_failed", requestId }, 409, requestId);
    }
  }

  const employeeDocumentsMatch = url.pathname.match(/^\/v1\/hr\/employees\/([A-Za-z0-9._:-]{1,80})\/documents$/);
  if (employeeDocumentsMatch && request.method === "GET") {
    const employeeId = employeeDocumentsMatch[1];
    const rows = await env.DB.prepare(
      "SELECT id,document_type,classification,document_status,issued_at,expires_at,uploaded_by,created_at FROM employee_documents WHERE company_id=?1 AND employee_profile_id=?2 ORDER BY created_at DESC LIMIT 100",
    ).bind(companyId, employeeId).all();
    return json({ data: rows.results ?? [], requestId }, 200, requestId);
  }
  if (employeeDocumentsMatch && request.method === "POST") {
    const employeeId = employeeDocumentsMatch[1];
    const parsed = await readBody(request, 4_096);
    if (parsed.error) return json({ error: parsed.error, requestId }, parsed.status, requestId);
    const body = parsed.value;
    const storedFileId = clean(body.storedFileId, 80);
    const documentType = clean(body.documentType, 40).toUpperCase();
    const requestedClass = clean(body.classification || "CONFIDENTIAL", 16).toUpperCase();
    const issuedAt = dateOnly(body.issuedAt);
    const expiresAt = dateOnly(body.expiresAt);
    const reason = reasonText(body);
    if (!safeId(storedFileId) || !EMPLOYEE_DOCUMENT_TYPES.has(documentType) || !CLASSIFICATION_RANK.has(requestedClass) || !reason) {
      return json({ error: "employee_document_fields_invalid", requestId }, 400, requestId);
    }
    if ((body.issuedAt !== undefined && issuedAt === undefined) || (body.expiresAt !== undefined && expiresAt === undefined)
      || (issuedAt && expiresAt && expiresAt < issuedAt)) {
      return json({ error: "employee_document_dates_invalid", requestId }, 400, requestId);
    }
    const employee = await env.DB.prepare(
      "SELECT id FROM employee_profiles WHERE company_id=?1 AND id=?2 LIMIT 1",
    ).bind(companyId, employeeId).first();
    if (!employee) return json({ error: "employee_profile_not_found", requestId }, 404, requestId);
    const file = await env.DB.prepare(
      "SELECT id,classification,size_bytes FROM stored_files WHERE company_id=?1 AND id=?2 LIMIT 1",
    ).bind(companyId, storedFileId).first();
    if (!file || file.classification === "PUBLIC" || Number(file.size_bytes) <= 0 || !CLASSIFICATION_RANK.has(file.classification)) {
      return json({ error: "private_company_file_required", requestId }, 409, requestId);
    }
    const classification = CLASSIFICATION_RANK.get(file.classification) > CLASSIFICATION_RANK.get(requestedClass)
      ? file.classification : requestedClass;
    const id = crypto.randomUUID();
    try {
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO employee_documents (id,company_id,employee_profile_id,stored_file_id,document_type,classification,issued_at,expires_at,uploaded_by) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        ).bind(id, companyId, employeeId, storedFileId, documentType, classification, issuedAt, expiresAt, actorId),
        audit(env, companyId, actorId, "HR_EMPLOYEE_DOCUMENT_LINKED", "EMPLOYEE_DOCUMENT", id, requestId, null, {
          employeeId, documentType, classification, issuedAt, expiresAt, reason,
        }),
      ]);
      return json({ data: { id, documentType, classification, documentStatus: "ACTIVE" }, requestId }, 201, requestId);
    } catch (error) {
      console.error("[opoint/hr] employee document link failed", { type: error?.name || "Error" });
      return json({ error: "employee_document_link_failed", requestId }, 409, requestId);
    }
  }

  return json({ error: "hr_route_not_found", requestId }, 404, requestId);
}
