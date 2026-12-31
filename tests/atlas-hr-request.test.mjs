import test from "node:test";
import assert from "node:assert/strict";
import { resolveHrRead, resolveHrWrite } from "../lib/server/hr-request.mjs";
const query = values => new URLSearchParams(values);
test("people reads are explicit company-scoped routes and reject ambiguous or injected paths",()=>{
  assert.deepEqual(resolveHrRead(query({companyId:"c",view:"hr-summary"})),{companyId:"c",path:"/v1/hr/summary",method:"GET"});
  assert.equal(resolveHrRead(query({companyId:"c",view:"hr-employee-documents",employeeId:"e"})).path,"/v1/hr/employees/e/documents");
  for (const q of ["companyId=c&companyId=x&view=hr-summary","companyId=c&view=__proto__","companyId=c&view=hr-employee-documents&employeeId=..","companyId=c&view=hr-employee-assignments&employeeId=e%2Fother","companyId=c&view=hr-summary&path=%2Fv1%2Fadmin"]) assert.equal(resolveHrRead(new URLSearchParams(q)),null);
});
test("people writes only forward allowlisted fields and known methods",()=>{
  const body = {companyId:"c",action:"update-employee",employeeId:"e",employmentStatus:"ACTIVE",reason:"return reviewed",roleKey:"OWNER",userId:"spoof",path:"/v1/admin"};
  assert.deepEqual(resolveHrWrite(body),{companyId:"c",path:"/v1/hr/employees/e",method:"PATCH",body:{employmentStatus:"ACTIVE",reason:"return reviewed"}});
  assert.equal(resolveHrWrite({...body,employeeId:"../e"}),null);
  assert.equal(resolveHrWrite({...body,companyId:""}),null);
  assert.equal(resolveHrWrite({...body,reason:"no"}),null);
  assert.equal(resolveHrWrite({...body,action:"membership-status",membershipId:"e",status:"REVOKED"}),null);
  assert.equal(resolveHrWrite({...body,action:"membership-status",membershipId:"e",status:"ACTIVE"}).path,"/v1/staff/e/status");
});
