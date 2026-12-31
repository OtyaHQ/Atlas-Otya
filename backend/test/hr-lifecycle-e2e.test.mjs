import test from "node:test";
import assert from "node:assert/strict";
import { openRehearsalDatabase } from "../portable/sqlite-d1.mjs";
import { bootstrapRehearsal } from "../portable/bootstrap.mjs";
import { handleHrRoutes } from "../src/hr.mjs";
import { handleStaffMembershipStatusManagement } from "../src/staff-invitations.mjs";

test("actual Atlas SQL: register employment, activate, suspend, review return, restore and terminate", async()=>{
 const db=openRehearsalDatabase();
 try {
  bootstrapRehearsal(db.sqlite);
  db.sqlite.exec("INSERT INTO companies(id,slug,display_name) VALUES ('c','c','Otya'); INSERT INTO staff_memberships(id,company_id,identity_subject,display_name,role_key,status) VALUES ('owner','c','owner-identity','Owner','OWNER','ACTIVE'),('worker','c','worker-identity','Worker','CASHIER','PENDING'),('admin','c','admin-identity','Admin','ADMIN','ACTIVE');");
  const env={DB:db.DB};
  const owner={company_id:"c",membership_id:"owner",role_key:"OWNER"};
  const admin={company_id:"c",membership_id:"admin",role_key:"ADMIN"};
  const identity={userId:"owner-identity"};
  const hr=(method,path,body,member=owner,actor=identity)=>handleHrRoutes(new Request("https://atlas.test"+path,{method,headers:{"content-type":"application/json"},body:JSON.stringify(body)}),env,actor,member,new URL("https://atlas.test"+path),crypto.randomUUID());
  const access=(status)=>handleStaffMembershipStatusManagement(new Request("https://atlas.test/v1/staff/worker/status",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({status,reason:"Reviewed employment record"})}),env,identity,owner,new URL("https://atlas.test/v1/staff/worker/status"),crypto.randomUUID());
  const read=()=>db.sqlite.prepare("SELECT ep.employment_status,sm.status FROM employee_profiles ep JOIN staff_memberships sm ON sm.id=ep.staff_membership_id WHERE sm.id='worker'").get();
  const forbidden=await hr("POST","/v1/hr/employees",{staffMembershipId:"admin",employeeNumber:"A-01",reason:"Review"},admin,{userId:"admin-identity"});
  assert.equal(forbidden.status,403);
  const created=await hr("POST","/v1/hr/employees",{staffMembershipId:"worker",employeeNumber:"E-001",hireDate:"2026-12-01",reason:"Hired employee"});
  assert.equal(created.status,201);
  const profileId=(await created.json()).data.id;
  const update=(employmentStatus)=>hr("PATCH","/v1/hr/employees/"+profileId,{employmentStatus,reason:"Reviewed employment status"});
  assert.equal((await update("ACTIVE")).status,409,"pending access is not employment activation");
  assert.equal((await access("ACTIVE")).status,200);
  assert.equal((await update("ACTIVE")).status,200);
  assert.equal((await update("SUSPENDED")).status,200);
  assert.deepEqual({...read()},{employment_status:"SUSPENDED",status:"SUSPENDED"});
  assert.equal((await access("ACTIVE")).status,409,"cannot bypass HR suspension");
  assert.equal((await update("ACTIVE")).status,200,"employment is cleared first");
  assert.deepEqual({...read()},{employment_status:"ACTIVE",status:"SUSPENDED"});
  assert.equal((await access("ACTIVE")).status,200,"access requires its own review");
  assert.equal((await update("TERMINATED")).status,200);
  assert.deepEqual({...read()},{employment_status:"TERMINATED",status:"REVOKED"});
  assert.equal((await access("ACTIVE")).status,409);
  assert.ok(db.sqlite.prepare("SELECT count(*) AS total FROM audit_events WHERE action LIKE 'HR_%'").get().total>=4);
  const events=db.sqlite.prepare("SELECT payload_json FROM outbox_events WHERE event_type='STAFF_ACCOUNT_EMAIL'").all().map(r=>JSON.parse(r.payload_json).eventType);
  assert.ok(events.includes("MEMBERSHIP_SUSPENDED")&&events.includes("MEMBERSHIP_REVOKED"));
  assert.deepEqual(db.sqlite.prepare("PRAGMA foreign_key_check").all(),[]);
 }finally{db.close();}
});
