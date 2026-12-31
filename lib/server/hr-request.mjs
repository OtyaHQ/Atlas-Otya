// Explicit company-scoped route contract; no client-chosen upstream paths.
const safeId = value => typeof value === "string" && /^[A-Za-z0-9._:-]{1,80}$/.test(value) && value !== "." && value !== "..";
const id = value => safeId(value) ? encodeURIComponent(value) : null;
const fields = (body, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(body, key)).map(key => [key, body[key]]));
export function resolveHrRead(params) {
  const companyId = params.get("companyId");
  const view = params.get("view");
  if (!safeId(companyId) || params.getAll("companyId").length !== 1 || params.getAll("view").length !== 1) return null;
  if ([...params.keys()].some(key => !["companyId","view","employeeId"].includes(key))) return null;
  const staticPaths = { "hr-summary":"/v1/hr/summary", "hr-reference-data":"/v1/hr/reference-data", "hr-employees":"/v1/hr/employees" };
  if (Object.hasOwn(staticPaths, view) && !params.has("employeeId")) return { companyId, path: staticPaths[view], method:"GET" };
  const employeeId = id(params.get("employeeId"));
  if (!employeeId || params.getAll("employeeId").length !== 1) return null;
  if (view === "hr-employee-assignments") return { companyId, path: "/v1/hr/employees/"+employeeId+"/assignments", method:"GET" };
  if (view === "hr-employee-documents") return { companyId, path: "/v1/hr/employees/"+employeeId+"/documents", method:"GET" };
  return null;
}
export function resolveHrWrite(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !safeId(body.companyId) || typeof body.reason !== "string" || body.reason.trim().length < 4 || body.reason.length > 300) return null;
  const companyId = body.companyId;
  const employeeId = id(body.employeeId);
  const assignmentId = id(body.assignmentId);
  const membershipId = id(body.membershipId);
  const build = (path, method, keys) => ({ companyId, path, method, body: fields(body, [...keys,"reason"]) });
  switch(body.action) {
    case "create-employee": return build("/v1/hr/employees","POST",["staffMembershipId","employeeNumber","employmentType","hireDate","workEmail","workPhone","notes"]);
    case "update-employee": return employeeId ? build("/v1/hr/employees/"+employeeId,"PATCH",["employmentStatus","hireDate","endDate","employmentType","workEmail","workPhone","notes"]) : null;
    case "create-employee-assignment": return employeeId ? build("/v1/hr/employees/"+employeeId+"/assignments","POST",["branchId","departmentId","positionId","assignmentType","startsAt","endsAt"]) : null;
    case "update-employee-assignment": return assignmentId ? build("/v1/hr/assignments/"+assignmentId,"PATCH",["status"]) : null;
    case "register-employee-document": return employeeId ? build("/v1/hr/employees/"+employeeId+"/documents","POST",["storedFileId","documentType","classification","issuedAt","expiresAt"]) : null;
    case "membership-status": return membershipId && body.status === "ACTIVE" ? build("/v1/staff/"+membershipId+"/status","POST",["status"]) : null;
    default: return null;
  }
}
