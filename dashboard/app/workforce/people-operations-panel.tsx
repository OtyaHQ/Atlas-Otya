"use client";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { BriefcaseBusiness, FileText, Plus, RefreshCw, UserPlus, Users } from "lucide-react";

type Envelope<T> = { data?: T; error?: string };
function hrFeedback(status:number,readOnly:boolean,code?:string){
  if(status===401)return "Your session has expired. Return to sign in.";
  if(status===403)return "You do not have permission for this HR action.";
  if(code==="active_employment_requires_hire_date_and_active_membership")return "Initial employment activation requires a hire date and active account.";
  if(code==="employment_review_required_before_access")return "Review and clear the employment suspension before restoring access.";
  if(status===409)return "This record conflicts with its current state. Refresh and review before repeating the action.";
  if(status===400||status===413||status===422)return "Review the information and reason you entered.";
  return readOnly?"HR records are unavailable. Refresh to try again.":"The update could not be confirmed. Refresh records before trying again.";
}
type EligibleStaff = { staff_membership_id:string; display_name:string; email:string|null; role_key:string; status:string };
type Department = { id:string; name:string; department_code:string; status:string };
type Position = { id:string; department_id:string|null; title:string; position_code:string; status:string };
type Branch = { id:string; name:string; branch_code:string; status:string };
type ReferenceData = { departments:Department[]; positions:Position[]; branches:Branch[]; eligibleStaff:EligibleStaff[] };
type Employee = {
  id:string; staff_membership_id:string; employee_number:string; employment_type:string;
  employment_status:"PREBOARDING"|"ACTIVE"|"ON_LEAVE"|"SUSPENDED"|"TERMINATED";
  hire_date:string|null; end_date:string|null; work_phone:string|null; work_email:string|null;
  display_name:string; account_email:string|null; role_key:string; membership_status:string;
  branch_name:string|null; department_name:string|null; position_title:string|null;
};
type Assignment = { id:string; branch_name:string|null; department_name:string|null; position_title:string|null; assignment_type:string; starts_at:string; ends_at:string|null; status:string };
type EmployeeDocument = { id:string; document_type:string; classification:string; document_status:string; issued_at:string|null; expires_at:string|null };
type Summary = {
  employees:{total:number;preboarding:number;active:number;onLeave:number;suspended:number;terminated:number};
  assignments:{total:number;active:number;suspended:number};
  documents:{total:number;active:number;expired:number};
};
const EMPLOYMENT_TYPES=["PERMANENT","FIXED_TERM","CASUAL","CONTRACTOR","INTERN"];
const ASSIGNMENT_TYPES=["PRIMARY","SECONDARY","TEMPORARY","ACTING"];
const DOCUMENT_TYPES=["EMPLOYMENT_CONTRACT","OFFER_LETTER","CV","QUALIFICATION","IDENTITY_DOCUMENT","WORK_PERMIT","POLICY_ACKNOWLEDGEMENT","PERFORMANCE_REVIEW","DISCIPLINARY_RECORD","LEAVE_APPROVAL","EXIT_DOCUMENT","OTHER"];
const badge=(value?:string)=>value==="ACTIVE"||value==="VERIFIED"?"badge green":["PREBOARDING","ON_LEAVE","SUSPENDED","PENDING"].includes(value||"")?"badge amber":["TERMINATED","REVOKED","ENDED","EXPIRED"].includes(value||"")?"badge red":"badge";
async function get<T>(endpoint:string,view:string,companyId:string,extras:Record<string,string>={}):Promise<T>{
  const query=new URLSearchParams({view,companyId,...extras});
  const response=await fetch(endpoint+"?"+query.toString(),{method:"GET",credentials:"same-origin",cache:"no-store",headers:{Accept:"application/json"},signal:AbortSignal.timeout(15000)});
  const body=await response.json().catch(()=>({})) as Envelope<T>;
  if(!response.ok) throw new Error(hrFeedback(response.status,true,body.error));
  const data=body.data as unknown;
  if (view === "hr-summary") {
    if (!data || typeof data !== "object" || !["employees","assignments","documents"].every(key => { const part=(data as Record<string,unknown>)[key]; return part && typeof part==="object" && Number.isFinite((part as Record<string,unknown>).total); })) throw new Error("HR records are unavailable. Refresh and try again.");
  } else if (view === "hr-reference-data") {
    if (!data || typeof data !== "object" || !["departments","positions","branches","eligibleStaff"].every(key => Array.isArray((data as Record<string,unknown>)[key]))) throw new Error("HR reference records are unavailable.");
  } else if (!Array.isArray(data) || data.some(row=>!row||typeof row!=="object"||Array.isArray(row))) throw new Error("HR records are unavailable.");
  return data as T;
}
async function post<T>(endpoint:string,companyId:string,action:string,payload:Record<string,unknown>):Promise<T>{
  const response=await fetch(endpoint,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify({companyId,action,...payload}),signal:AbortSignal.timeout(15000)}).catch(()=>{throw new Error(hrFeedback(0,false));});
  const body=await response.json().catch(()=>({})) as Envelope<T>;
  if(!response.ok) throw new Error(hrFeedback(response.status,false,body.error));
  if (!body.data || typeof body.data !== "object") throw new Error("The update could not be confirmed. Refresh records before trying again.");
  return body.data as T;
}
function dateLabel(value?:string|null){if(!value)return "—";const d=new Date(value);return Number.isNaN(d.getTime())?value:d.toLocaleDateString();}

export default function PeopleOperationsPanel({companyId,reason,onReasonChange,endpoint="/api/otya/workforce",onChanged}:{companyId:string;reason:string;onReasonChange:(value:string)=>void;endpoint?:string;onChanged?:()=>Promise<void>}){
  const [summary,setSummary]=useState<Summary|null>(null);
  const [reference,setReference]=useState<ReferenceData>({departments:[],positions:[],branches:[],eligibleStaff:[]});
  const [employees,setEmployees]=useState<Employee[]>([]);
  const [selectedEmployeeId,setSelectedEmployeeId]=useState("");
  const [assignments,setAssignments]=useState<Assignment[]>([]);
  const [documents,setDocuments]=useState<EmployeeDocument[]>([]);
  const [staffMembershipId,setStaffMembershipId]=useState("");
  const [employeeNumber,setEmployeeNumber]=useState("");
  const [employmentType,setEmploymentType]=useState("PERMANENT");
  const [hireDate,setHireDate]=useState("");
  const [workEmail,setWorkEmail]=useState("");
  const [workPhone,setWorkPhone]=useState("");
  const [assignmentBranch,setAssignmentBranch]=useState("");
  const [assignmentDepartment,setAssignmentDepartment]=useState("");
  const [assignmentPosition,setAssignmentPosition]=useState("");
  const [assignmentType,setAssignmentType]=useState("PRIMARY");
  const [storedFileId,setStoredFileId]=useState("");
  const [documentType,setDocumentType]=useState("EMPLOYMENT_CONTRACT");
  const [issuedAt,setIssuedAt]=useState("");
  const [expiresAt,setExpiresAt]=useState("");
  const [hireDateInputs,setHireDateInputs]=useState<Record<string,string>>({});
  const [busy,setBusy]=useState(false);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const loadGeneration=useRef(0);
  const detailGeneration=useRef(0);
  const writeInFlight=useRef(false);

  const selected=useMemo(()=>employees.find(row=>row.id===selectedEmployeeId)??null,[employees,selectedEmployeeId]);
  const activeBranches=useMemo(()=>reference.branches.filter(x=>x.status==="ACTIVE"),[reference.branches]);
  const activeDepartments=useMemo(()=>reference.departments.filter(x=>x.status==="ACTIVE"),[reference.departments]);
  const activePositions=useMemo(()=>reference.positions.filter(x=>x.status==="ACTIVE"&&(!x.department_id||!assignmentDepartment||x.department_id===assignmentDepartment)),[reference.positions,assignmentDepartment]);

  const load=useCallback(async()=>{
    if(!companyId)return;
    const generation=++loadGeneration.current;
    setLoading(true);setError("");
    try{
      const [s,r,e]=await Promise.all([
        get<Summary>(endpoint,"hr-summary",companyId),
        get<ReferenceData>(endpoint,"hr-reference-data",companyId),
        get<Employee[]>(endpoint,"hr-employees",companyId),
      ]);
      if(generation!==loadGeneration.current)return;
      setSummary(s);setReference(r);setEmployees(e);
      setAssignmentBranch(old=>r.branches.some(x=>x.id===old&&x.status==="ACTIVE")?old:r.branches.find(x=>x.status==="ACTIVE")?.id??"");
      setSelectedEmployeeId(old=>e.some(x=>x.id===old)?old:e[0]?.id??"");
    }catch(err){if(generation===loadGeneration.current){setError(err instanceof Error?err.message:"hr_data_unavailable");setSummary(null);setEmployees([]);setReference({departments:[],positions:[],branches:[],eligibleStaff:[]});setSelectedEmployeeId("");}}
    finally{if(generation===loadGeneration.current)setLoading(false);}
  },[companyId,endpoint]);
  const loadSelected=useCallback(async(id:string)=>{
    const generation=++detailGeneration.current;
    setAssignments([]);setDocuments([]);
    if(!companyId||!id)return;
    try{
      const [a,d]=await Promise.all([
        get<Assignment[]>(endpoint,"hr-employee-assignments",companyId,{employeeId:id}),
        get<EmployeeDocument[]>(endpoint,"hr-employee-documents",companyId,{employeeId:id}),
      ]);
      if(generation===detailGeneration.current){setAssignments(a);setDocuments(d);}
    }catch(err){if(generation===detailGeneration.current)setError(err instanceof Error?err.message:"hr_employee_detail_unavailable");}
  },[companyId,endpoint]);
  useEffect(()=>{void load();return()=>{loadGeneration.current++;};},[load]);
  useEffect(()=>{void loadSelected(selectedEmployeeId);return()=>{detailGeneration.current++;};},[selectedEmployeeId,loadSelected]);

  async function createProfile(event:FormEvent){
    event.preventDefault();if(reason.trim().length<4)return;
    if(writeInFlight.current || loading || !summary) return;
    writeInFlight.current=true;
    setBusy(true);setError("");setNotice("");
    try{
      await post(endpoint,companyId,"create-employee",{staffMembershipId,employeeNumber,employmentType,hireDate:hireDate||null,workEmail:workEmail||null,workPhone:workPhone||null,reason});
      setStaffMembershipId("");setEmployeeNumber("");setEmploymentType("PERMANENT");setHireDate("");setWorkEmail("");setWorkPhone("");
      setNotice("Preboarding record created. Activation requires a hire date and active Atlas membership.");
      await load();
    }catch(err){setError(err instanceof Error?err.message:"employee_profile_creation_failed");}
    finally{writeInFlight.current=false;setBusy(false);}
  }
  async function changeEmployment(employee:Employee,nextStatus:string){
    if(reason.trim().length<4)return;
    const effectiveHireDate=nextStatus==="ACTIVE"?(employee.hire_date||hireDateInputs[employee.id]||""):employee.hire_date;
    if(nextStatus==="ACTIVE"&&!effectiveHireDate){setError("Enter a hire date before activating employment.");return;}
    if(nextStatus==="TERMINATED"&&!window.confirm("Terminate this employment and revoke Atlas membership and active assignments?"))return;
    if(writeInFlight.current || loading || !summary) return;
    writeInFlight.current=true;
    setBusy(true);setError("");setNotice("");
    try{
      await post(endpoint,companyId,"update-employee",{employeeId:employee.id,employmentStatus:nextStatus,...(nextStatus==="ACTIVE"?{hireDate:effectiveHireDate}:{}),...(nextStatus==="TERMINATED"?{endDate:new Date().toISOString().slice(0,10)}:{}),reason});
      setNotice(nextStatus==="TERMINATED"?"Employment terminated; Atlas membership and assignments were revoked.":nextStatus==="ON_LEAVE"?"Leave recorded; HR assignments are suspended and account access remains separate.":nextStatus==="SUSPENDED"?"Employment and Atlas membership suspended.":"Employment status updated. Review membership access and assignments separately.");
      await load();await loadSelected(employee.id);await onChanged?.();
    }catch(err){setError(err instanceof Error?err.message:"employment_status_update_failed");}
    finally{writeInFlight.current=false;setBusy(false);}
  }
  async function restoreAccess(employee:Employee){
    if(employee.employment_status!=="ACTIVE"||employee.membership_status!=="SUSPENDED"||reason.trim().length<4)return;
    if(writeInFlight.current || loading || !summary) return;
    writeInFlight.current=true;
    setBusy(true);setError("");setNotice("");
    try{
      await post(endpoint,companyId,"membership-status",{membershipId:employee.staff_membership_id,status:"ACTIVE",reason});
      setNotice("Atlas membership reactivated after a separate employment review.");await load();await onChanged?.();
    }catch(err){setError(err instanceof Error?err.message:"membership_reactivation_failed");}
    finally{writeInFlight.current=false;setBusy(false);}
  }
  async function createAssignment(event:FormEvent){
    event.preventDefault();if(!selected||reason.trim().length<4)return;
    if(writeInFlight.current || loading || !summary) return;
    writeInFlight.current=true;
    setBusy(true);setError("");setNotice("");
    try{
      await post(endpoint,companyId,"create-employee-assignment",{employeeId:selected.id,branchId:assignmentBranch,departmentId:assignmentDepartment||null,positionId:assignmentPosition||null,assignmentType,reason});
      setNotice("HR organisation assignment created. Retail/Mobile Money permissions remain a separate approval.");
      await load();await loadSelected(selected.id);
    }catch(err){setError(err instanceof Error?err.message:"employee_assignment_creation_failed");}
    finally{writeInFlight.current=false;setBusy(false);}
  }
  async function changeAssignment(row:Assignment,status:string){
    if(reason.trim().length<4)return;
    if(writeInFlight.current || loading || !summary) return;
    writeInFlight.current=true;
    setBusy(true);setError("");setNotice("");
    try{
      await post(endpoint,companyId,"update-employee-assignment",{assignmentId:row.id,status,reason});
      setNotice("Employment assignment updated.");if(selected)await loadSelected(selected.id);await load();
    }catch(err){setError(err instanceof Error?err.message:"employee_assignment_update_failed");}
    finally{writeInFlight.current=false;setBusy(false);}
  }
  async function linkDocument(event:FormEvent){
    event.preventDefault();if(!selected||reason.trim().length<4)return;
    if(writeInFlight.current || loading || !summary) return;
    writeInFlight.current=true;
    setBusy(true);setError("");setNotice("");
    try{
      await post(endpoint,companyId,"register-employee-document",{employeeId:selected.id,storedFileId,documentType,classification:"CONFIDENTIAL",issuedAt:issuedAt||null,expiresAt:expiresAt||null,reason});
      setStoredFileId("");setIssuedAt("");setExpiresAt("");setNotice("Private employee document linked to existing company storage.");
      await loadSelected(selected.id);
    }catch(err){setError(err instanceof Error?err.message:"employee_document_link_failed");}
    finally{writeInFlight.current=false;setBusy(false);}
  }

  const canWrite=!busy&&!loading&&!!summary&&reason.trim().length>=4;
  return <div className="governance-stack">
    <div className="grid-4">
      <div className="stat"><div className="stat-label">Employee profiles</div><div className="stat-value">{summary?.employees.total??"—"}</div><div className="stat-foot">{summary?.employees.preboarding??"—"} preboarding</div></div>
      <div className="stat"><div className="stat-label">Active employees</div><div className="stat-value">{summary?.employees.active??"—"}</div><div className="stat-foot">{summary?.employees.onLeave??"—"} on leave</div></div>
      <div className="stat"><div className="stat-label">HR assignments</div><div className="stat-value">{summary?.assignments.active??"—"}</div><div className="stat-foot">{summary?.assignments.suspended??"—"} suspended</div></div>
      <div className="stat"><div className="stat-label">Employee documents</div><div className="stat-value">{summary?.documents.total??"—"}</div><div className="stat-foot">{summary?.documents.expired??"—"} expired</div></div>
    </div>
    {error?<div className="message error" role="alert">{error}</div>:null}
    {notice?<div className="message success" role="status">{notice}</div>:null}
    <div className="field full-width hr-change-reason">
      <label htmlFor="hrChangeReason">Reason for HR changes</label>
      <input className="input" id="hrChangeReason" value={reason} onChange={event=>onReasonChange(event.target.value)} maxLength={300} minLength={4} required/>
    </div>
    <section className="panel">
      <div className="panel-head"><div><h2>Create employment record</h2><p>Link a registered staff account to its employment record.</p></div><UserPlus size={18}/></div>
      <form className="form-grid" onSubmit={createProfile}>
        <div className="field"><label htmlFor="hrStaffMembership">Existing staff membership</label><select className="input" id="hrStaffMembership" value={staffMembershipId} onChange={e=>setStaffMembershipId(e.target.value)} required><option value="">Choose an Atlas member</option>{reference.eligibleStaff.map(x=><option key={x.staff_membership_id} value={x.staff_membership_id}>{x.display_name} · {x.role_key} · {x.status}</option>)}</select></div>
        <div className="field"><label htmlFor="hrEmployeeNumber">Employee number</label><input className="input" id="hrEmployeeNumber" value={employeeNumber} onChange={e=>setEmployeeNumber(e.target.value.toUpperCase())} maxLength={32} required/></div>
        <div className="field"><label htmlFor="hrEmploymentType">Employment type</label><select className="input" id="hrEmploymentType" value={employmentType} onChange={e=>setEmploymentType(e.target.value)}>{EMPLOYMENT_TYPES.map(x=><option key={x}>{x}</option>)}</select></div>
        <div className="field"><label htmlFor="hrHireDate">Hire date (optional at preboarding)</label><input className="input" id="hrHireDate" type="date" value={hireDate} onChange={e=>setHireDate(e.target.value)}/></div>
        <div className="field"><label htmlFor="hrWorkEmail">Work email (optional)</label><input className="input" id="hrWorkEmail" type="email" value={workEmail} onChange={e=>setWorkEmail(e.target.value)} maxLength={254}/></div>
        <div className="field"><label htmlFor="hrWorkPhone">Work phone (optional)</label><input className="input" id="hrWorkPhone" value={workPhone} onChange={e=>setWorkPhone(e.target.value)} maxLength={30}/></div>
        <div className="form-action"><button className="button primary" type="submit" disabled={!canWrite||!staffMembershipId||!employeeNumber}><Plus size={14}/> Create preboarding record</button></div>
        {!reference.eligibleStaff.length?<p className="form-hint full-width">No eligible memberships are available. Register the employee in Onboarding and have them link their account before creating employment.</p>:null}
      </form>
    </section>
    <section className="panel">
      <div className="panel-head"><div><h2>Employee lifecycle</h2><p>Termination revokes Atlas membership and operational assignments. Ownership transfer is a separate controlled process.</p></div><Users size={18}/></div>
      <div className="table-wrap"><table><thead><tr><th>Employee</th><th>Employment</th><th>Account</th><th>Type / hire date</th><th>Department / position</th><th>Actions</th></tr></thead><tbody>
        {employees.map(employee=><tr key={employee.id}>
          <td><strong>{employee.display_name}</strong><br/><small>{employee.employee_number} · {employee.work_email||employee.account_email||"No email"}</small></td>
          <td><span className={badge(employee.employment_status)}>{employee.employment_status}</span></td>
          <td><span className={badge(employee.membership_status)}>{employee.membership_status}</span></td>
          <td>{employee.employment_type}<br/><small>{dateLabel(employee.hire_date)}</small></td>
          <td>{employee.department_name||"Not assigned"}<br/><small>{employee.position_title||employee.branch_name||"No primary assignment"}</small></td>
          <td><div className="action-row">
            <button className="button small" onClick={()=>setSelectedEmployeeId(employee.id)} disabled={busy}>Manage</button>
            {employee.employment_status==="PREBOARDING"?<button className="button small primary" onClick={()=>void changeEmployment(employee,"ACTIVE")} disabled={!canWrite}>Activate</button>:null}
            {employee.employment_status==="ACTIVE"?<button className="button small" onClick={()=>void changeEmployment(employee,"ON_LEAVE")} disabled={!canWrite}>Leave</button>:null}
            {employee.employment_status==="ON_LEAVE"?<button className="button small" onClick={()=>void changeEmployment(employee,"ACTIVE")} disabled={!canWrite}>Return</button>:null}
            {["ACTIVE","ON_LEAVE"].includes(employee.employment_status)?<button className="button small danger" onClick={()=>void changeEmployment(employee,"SUSPENDED")} disabled={!canWrite}>Suspend</button>:null}
            {employee.employment_status==="SUSPENDED"?<button className="button small" onClick={()=>void changeEmployment(employee,"ACTIVE")} disabled={!canWrite}>Clear suspension</button>:null}
            {employee.employment_status!=="TERMINATED"?<button className="button small danger" onClick={()=>void changeEmployment(employee,"TERMINATED")} disabled={!canWrite}>Terminate</button>:null}
            {employee.employment_status==="ACTIVE"&&employee.membership_status==="SUSPENDED"?<button className="button small primary" onClick={()=>void restoreAccess(employee)} disabled={!canWrite}>Restore account</button>:null}
          </div>
          {employee.employment_status==="PREBOARDING"&&!employee.hire_date?<div className="action-row"><input className="input compact-input" aria-label={"Hire date for "+employee.display_name} type="date" value={hireDateInputs[employee.id]??""} onChange={e=>setHireDateInputs(old=>({...old,[employee.id]:e.target.value}))}/></div>:null}
          </td>
        </tr>)}
        {!employees.length?<tr><td colSpan={6}><div className="empty">{loading?"Loading employment records…":summary?"No employee profiles yet. Create one from an existing Atlas membership.":"Employment records are unavailable. Refresh to review."}</div></td></tr>:null}
      </tbody></table></div>
    </section>
    {selected?<>
      <section className="panel">
        <div className="panel-head"><div><h2>{selected.display_name}: organisation assignment</h2><p>HR department/position assignments are separate from Retail and Mobile Money permissions.</p></div><BriefcaseBusiness size={18}/></div>
        <form className="form-grid" onSubmit={createAssignment}>
          <div className="field"><label>Employee</label><input className="input" value={selected.display_name+" · "+selected.employee_number} disabled/></div>
          <div className="field"><label htmlFor="hrAssignmentType">Assignment type</label><select className="input" id="hrAssignmentType" value={assignmentType} onChange={e=>setAssignmentType(e.target.value)}>{ASSIGNMENT_TYPES.map(x=><option key={x}>{x}</option>)}</select></div>
          <div className="field"><label htmlFor="hrAssignmentBranch">Branch</label><select className="input" id="hrAssignmentBranch" value={assignmentBranch} onChange={e=>setAssignmentBranch(e.target.value)} required><option value="">Choose branch</option>{activeBranches.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
          <div className="field"><label htmlFor="hrAssignmentDepartment">Department</label><select className="input" id="hrAssignmentDepartment" value={assignmentDepartment} onChange={e=>{setAssignmentDepartment(e.target.value);setAssignmentPosition("");}}><option value="">No department</option>{activeDepartments.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
          <div className="field"><label htmlFor="hrAssignmentPosition">Position</label><select className="input" id="hrAssignmentPosition" value={assignmentPosition} onChange={e=>setAssignmentPosition(e.target.value)}><option value="">No position</option>{activePositions.map(x=><option key={x.id} value={x.id}>{x.title}</option>)}</select></div>
          <div className="form-action"><button className="button primary" type="submit" disabled={!canWrite||selected.employment_status!=="ACTIVE"||selected.membership_status!=="ACTIVE"||!assignmentBranch}><Plus size={14}/> Add assignment</button></div>
          {selected.employment_status!=="ACTIVE"||selected.membership_status!=="ACTIVE"?<p className="form-hint full-width">Create assignments only when employment and Atlas membership are both active.</p>:null}
        </form>
        <div className="table-wrap"><table><thead><tr><th>Branch</th><th>Department</th><th>Position</th><th>Type</th><th>Dates</th><th>Status</th><th>Actions</th></tr></thead><tbody>
          {assignments.map(row=><tr key={row.id}><td>{row.branch_name||"—"}</td><td>{row.department_name||"—"}</td><td>{row.position_title||"—"}</td><td>{row.assignment_type}</td><td>{dateLabel(row.starts_at)} – {dateLabel(row.ends_at)}</td><td><span className={badge(row.status)}>{row.status}</span></td><td><div className="action-row">
            {row.status==="ACTIVE"?<button className="button small" onClick={()=>void changeAssignment(row,"SUSPENDED")} disabled={!canWrite}>Suspend</button>:null}
            {row.status==="SUSPENDED"?<button className="button small" onClick={()=>void changeAssignment(row,"ACTIVE")} disabled={!canWrite}>Resume</button>:null}
            {row.status!=="ENDED"?<button className="button small danger" onClick={()=>void changeAssignment(row,"ENDED")} disabled={!canWrite}>End</button>:null}
          </div></td></tr>)}
          {!assignments.length?<tr><td colSpan={7}><div className="empty">No HR assignments recorded.</div></td></tr>:null}
        </tbody></table></div>
      </section>
      <section className="panel">
        <div className="panel-head"><div><h2>{selected.display_name}: employee documents</h2><p>Link existing private company files. This screen does not upload documents.</p></div><FileText size={18}/></div>
        <form className="form-grid" onSubmit={linkDocument}>
          <div className="field"><label htmlFor="hrDocFile">Existing private file ID</label><input className="input" id="hrDocFile" value={storedFileId} onChange={e=>setStoredFileId(e.target.value)} required maxLength={80}/></div>
          <div className="field"><label htmlFor="hrDocType">Document type</label><select className="input" id="hrDocType" value={documentType} onChange={e=>setDocumentType(e.target.value)}>{DOCUMENT_TYPES.map(x=><option key={x}>{x}</option>)}</select></div>
          <div className="field"><label htmlFor="hrDocIssued">Issued date</label><input className="input" id="hrDocIssued" type="date" value={issuedAt} onChange={e=>setIssuedAt(e.target.value)}/></div>
          <div className="field"><label htmlFor="hrDocExpires">Expiry date</label><input className="input" id="hrDocExpires" type="date" value={expiresAt} onChange={e=>setExpiresAt(e.target.value)}/></div>
          <div className="form-action"><button className="button primary" type="submit" disabled={!canWrite||!storedFileId}><Plus size={14}/> Link private document</button></div>
        </form>
        <div className="table-wrap"><table><thead><tr><th>Type</th><th>Classification</th><th>Status</th><th>Issued</th><th>Expiry</th></tr></thead><tbody>
          {documents.map(doc=><tr key={doc.id}><td>{doc.document_type}</td><td>{doc.classification}</td><td><span className={badge(doc.document_status)}>{doc.document_status}</span></td><td>{dateLabel(doc.issued_at)}</td><td>{dateLabel(doc.expires_at)}</td></tr>)}
          {!documents.length?<tr><td colSpan={5}><div className="empty">No employee documents linked.</div></td></tr>:null}
        </tbody></table></div>
      </section>
    </>:null}
    <div className="toolbar"><p className="form-hint">HR records are confidential and separate from Atlas account memberships. This is not payroll, tax or legal advice; confirm employment obligations with a qualified adviser.</p><button className="button" onClick={()=>void load()} disabled={loading||busy}><RefreshCw size={13}/> Refresh HR records</button></div>
    {loading?<div className="empty"><span className="spinner"/> Loading people operations…</div>:null}
  </div>;
}
