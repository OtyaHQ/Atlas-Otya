"use client";

import { WorkspaceAppearanceControl, useWorkspaceAppearance } from "./appearance";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from "react";

import ProductCatalog from "./product-catalog";
import PurchaseLookup from "./purchase-lookup";
import FinanceControlPanel from "../../dashboard/app/workforce/finance-control-panel";
import PeopleOperationsPanel from "../../dashboard/app/workforce/people-operations-panel";
import "./browser-views.css";
import { LayoutDashboard, Package, ShoppingCart, Wallet, Users, BriefcaseBusiness, Mail, ShieldCheck, Menu, ChevronRight, RefreshCw } from "lucide-react";
import { workspaceHomeActions, workspaceDestinations, resolveWorkspaceSection, workspaceSectionHash, requireWorkspaceList, type WorkspaceSection } from "./workspace-navigation";
import "./workspace-shell.css";
import { workspaceRequestFeedback } from "./workspace-request-feedback";
import { invitationStage, onboardingSummary } from "./onboarding-status";

type Membership = {
  membership_id?: string;
  company_id: string;
  company_name?: string;
  company_slug?: string;
  role_key?: string;
  branch_id?: string | null;
  branch_name?: string | null;
  status?: string;
  company_status?: string;
};
type Session = { user: { userId: string; email: string; emailVerified: boolean }; memberships: Membership[]; sandbox?: boolean; ownerBootstrapAllowed?: boolean; };
type Branch = { id: string; name: string; district?: string | null; town_council?: string | null };
type Staff = { membership_id: string; display_name: string; email: string; role_key: string; membership_status: string; branch_name?: string | null };
type Invitation = { id: string; email: string; display_name: string; role_key: string; status: string; delivery_status: string; expires_at: string; branch_name?: string | null };
type PendingMembership = { membership_id: string; company_id: string; company_name: string; company_slug: string; display_name: string; email: string; role_key: string; status: "PENDING"; created_at: string };
type Assignment = { id: string; company_id?: string; work_area: string; duty_role: string; branch_name?: string; status: string };
type StaffAssignment = { id: string; staff_membership_id: string; display_name: string; email: string; membership_role: string; branch_id: string; branch_name: string; work_area: string; duty_role: string; status: string };

type ActivationReadiness = { companyStatus: string; readyToActivate: boolean; blockers: Array<{ code: string; message: string }> };
type LegalProfile = {
  registered_name?: string | null;
  legal_form?: string;
  incorporation_status?: string;
  incorporation_document_id?: string | null;
  ura_registration_status?: string;
  ura_document_id?: string | null;
  pdpo_registration_status?: string;
  pdpo_document_id?: string | null;
};

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers || {});
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  let response: Response;
  const readOnly = !init.method || init.method.toUpperCase() === "GET";
  try {
    response = await fetch(path, {
      ...init,
      credentials: "same-origin",
      cache: "no-store",
      headers,
      signal: init.signal ?? (readOnly ? AbortSignal.timeout(15000) : undefined),
    });
  } catch {
    throw new Error(workspaceRequestFeedback(0, readOnly));
  }
  if (response.status === 401) {
    window.location.replace("/workspace/sign-in");
    throw new Error(workspaceRequestFeedback(401, readOnly));
  }
  if (!response.ok) throw new Error(workspaceRequestFeedback(response.status, readOnly));
  if (response.status === 204 && !readOnly) return {} as T;
  try {
    const payload: unknown = await response.json();
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error();
    return payload as T;
  } catch {
    throw new Error(workspaceRequestFeedback(502, readOnly));
  }
}

export default function OtyaWorkspace() {
  const appearance = useWorkspaceAppearance();
  const [session, setSession] = useState<Session | null>(null);
  const [pendingMemberships, setPendingMemberships] = useState<PendingMembership[]>([]);
  const [pendingMembershipsLoaded, setPendingMembershipsLoaded] = useState(false);
  const [companyId, setCompanyId] = useState("");
  const [branches, setBranches] = useState<Branch[]>([]);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [staffAssignments, setStaffAssignments] = useState<StaffAssignment[]>([]);
  const [busy, setBusy] = useState(true);
  const [companyBusy, setCompanyBusy] = useState(false);
  const [companyDataReady, setCompanyDataReady] = useState(false);
  const [requestedSection, setRequestedSection] = useState("");
  const [mobileNav, setMobileNav] = useState(false);
  const sectionHeading = useRef<HTMLHeadingElement>(null);
  const focusSection = useRef(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [ownerInitializing, setOwnerInitializing] = useState(false);
  const ownerInitInFlight = useRef(false);
  const invitationInFlight = useRef(false);
  const [inviteName, setInviteName] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState("CASHIER");
  const [inviteBranch, setInviteBranch] = useState("");
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [staffView,setStaffView]=useState<"access"|"employment">("access");
  const [hrReason,setHrReason]=useState("");
  const [assignmentStaff, setAssignmentStaff] = useState("");
  const [assignmentBranch, setAssignmentBranch] = useState("");
  const [assignmentArea, setAssignmentArea] = useState("RETAIL");
  const [assignmentDuty, setAssignmentDuty] = useState("OPERATOR");
  const [assignmentReason, setAssignmentReason] = useState("");
  const [assignmentReasons, setAssignmentReasons] = useState<Record<string, string>>({});
  const [activationReadiness, setActivationReadiness] = useState<ActivationReadiness | null>(null);
  const [legalRegisteredName, setLegalRegisteredName] = useState("");
  const [legalForm, setLegalForm] = useState("UNKNOWN");
  const [incorporationStatus, setIncorporationStatus] = useState("UNVERIFIED");
  const [incorporationDocumentId, setIncorporationDocumentId] = useState("");
  const [uraRegistrationStatus, setUraRegistrationStatus] = useState("UNVERIFIED");
  const [uraDocumentId, setUraDocumentId] = useState("");
  const [pdpoRegistrationStatus, setPdpoRegistrationStatus] = useState("UNVERIFIED");
  const [pdpoDocumentId, setPdpoDocumentId] = useState("");
  const companyLoad = useRef(0);

  const membership = useMemo(
    () => session?.memberships.find((item) => item.company_id === companyId) ?? null,
    [session, companyId],
  );
  const role = (membership?.role_key || "").toUpperCase();
  const canManageStaff = ["OWNER", "ADMIN"].includes(role);
  const canInvite = ["OWNER", "ADMIN"].includes(role);
  const destinations = workspaceDestinations({
    active: membership?.status === "ACTIVE",
    manage: Boolean(membership && canManageStaff),
    finance: ["OWNER", "ADMIN", "ACCOUNTANT", "AUDITOR"].includes(role),
    setup: membership?.company_status === "SETUP",
  });
  const homeActions = workspaceHomeActions(destinations);
  const activeSection = resolveWorkspaceSection(requestedSection, destinations);
  const activeDestination = destinations.find(item => item.id === activeSection)!;
  useEffect(() => {
    function syncLocation() { setRequestedSection(window.location.hash); }
    syncLocation();
    window.addEventListener("hashchange", syncLocation);
    window.addEventListener("popstate", syncLocation);
    return () => { window.removeEventListener("hashchange", syncLocation); window.removeEventListener("popstate", syncLocation); };
  }, []);
  useEffect(() => {
    if (focusSection.current) {
      focusSection.current = false;
      sectionHeading.current?.focus();
      window.scrollTo({top:0});
    }
  }, [activeSection]);
  function navigate(section: WorkspaceSection) {
    const hash = workspaceSectionHash(section);
    if (window.location.hash !== hash) window.history.pushState(null, "", hash);
    setMobileNav(false);
    if (section === activeSection) { setRequestedSection(hash); sectionHeading.current?.focus(); return; }
    focusSection.current = true;
    setRequestedSection(hash);
  }
  const navigationIcons = { overview:LayoutDashboard, catalog:Package, purchases:ShoppingCart, finance:Wallet, staff:Users, duties:BriefcaseBusiness, invitations:Mail, activation:ShieldCheck };

  const loadCompany = useCallback(async (selectedCompanyId: string, selectedRole: string, companyStatus?: string) => {
    if (!selectedCompanyId) return;
    const generation = ++companyLoad.current;
    const current = () => companyLoad.current === generation;
    setCompanyBusy(true);
    setCompanyDataReady(false);
    setError("");
    let failed = false;
    function reportFailure() { failed = true; if (current()) setError("Some workspace records are unavailable. Refresh to try again."); }
    const query = "?companyId=" + encodeURIComponent(selectedCompanyId);
    const requests: Promise<unknown>[] = [
      api<{ data?: Branch[] }>("/api/otyapoint/workforce/branches" + query).then((r) => { if (current()) setBranches(requireWorkspaceList(r)); }).catch(() => { if (current()) { setBranches([]); reportFailure(); } }),
      api<{ data?: Assignment[] }>("/api/otyapoint/workforce/my-assignments").then((r) => { if (current()) setAssignments((requireWorkspaceList(r)).filter(item => item.company_id === selectedCompanyId)); }).catch(() => { if (current()) { setAssignments([]); reportFailure(); } }),
    ];
    if (["OWNER", "ADMIN"].includes(selectedRole)) {
      requests.push(api<{ data?: Staff[] }>("/api/otyapoint/workforce/staff" + query).then((r) => { if (current()) setStaff(requireWorkspaceList(r)); }).catch(() => { if (current()) { setStaff([]); reportFailure(); } }));
      requests.push(api<{ data?: StaffAssignment[] }>("/api/otyapoint/workforce/assignments" + query).then((r) => { if (current()) setStaffAssignments(requireWorkspaceList(r)); }).catch(() => { if (current()) { setStaffAssignments([]); reportFailure(); } }));
    } else {
      setStaff([]);
      setStaffAssignments([]);
    }
    if (["OWNER", "ADMIN"].includes(selectedRole)) {
      requests.push(api<{ data?: Invitation[] }>("/api/otyapoint/workforce/invitations" + query).then((r) => { if (current()) setInvitations(requireWorkspaceList(r)); }).catch(() => { if (current()) { setInvitations([]); reportFailure(); } }));
    } else { setInvitations([]); }
    if (["OWNER", "ADMIN"].includes(selectedRole) && companyStatus === "SETUP") {
      requests.push(api<{ data: ActivationReadiness }>("/api/otyapoint/governance/activation-readiness" + query).then((r) => { if (current()) setActivationReadiness(r.data); }).catch(() => { if (current()) { setActivationReadiness(null); reportFailure(); } }));
      requests.push(api<{ data?: LegalProfile | null }>("/api/otyapoint/governance/legal-profile" + query).then((r) => {
        if (!current()) return;
        const profile = r.data || null;
        setLegalRegisteredName(profile?.registered_name || "");
        setLegalForm(profile?.legal_form || "UNKNOWN");
        setIncorporationStatus(profile?.incorporation_status || "UNVERIFIED");
        setIncorporationDocumentId(profile?.incorporation_document_id || "");
        setUraRegistrationStatus(profile?.ura_registration_status || "UNVERIFIED");
        setUraDocumentId(profile?.ura_document_id || "");
        setPdpoRegistrationStatus(profile?.pdpo_registration_status || "UNVERIFIED");
        setPdpoDocumentId(profile?.pdpo_document_id || "");
      }).catch(() => { if (current()) { reportFailure(); } }));
    } else {
      setActivationReadiness(null);
    }
    await Promise.allSettled(requests);
    if (current()) { setCompanyBusy(false); setCompanyDataReady(!failed); }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const result = await api<{ authenticated: boolean; user?: Session["user"]; memberships?: Membership[]; sandbox?: boolean; ownerBootstrapAllowed?: boolean; }>("/api/otyapoint/session");
        if (!result.authenticated || !result.user) {
          window.location.replace("/workspace/sign-in");
          return;
        }
        if (cancelled) return;
        if (!Array.isArray(result.memberships) || result.memberships.some(item => !item || typeof item.company_id !== "string" || typeof item.role_key !== "string")) throw new Error("Your company access could not be verified. Refresh to try again.");
        const nextSession = { user: result.user, memberships: result.memberships, sandbox: result.sandbox === true, ownerBootstrapAllowed: result.ownerBootstrapAllowed === true };
        setSession(nextSession);
        const first = nextSession.memberships[0];
        if (first?.company_id) setCompanyId(first.company_id);
        try {
          const pending = await api<{ data?: PendingMembership[] }>("/api/otyapoint/pending-memberships");
          if (!cancelled) {
            setPendingMemberships(requireWorkspaceList(pending));
            setPendingMembershipsLoaded(true);
          }
        } catch {
          if (!cancelled) {
            setPendingMemberships([]);
            setPendingMembershipsLoaded(false);
          }
        }
      } catch (reason) {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "Could not load your Otya account.");
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (membership) void loadCompany(companyId, role, membership?.company_status);
  }, [companyId, membership, role, loadCompany]);

  async function sendInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!companyId || !companyDataReady || companyBusy || invitationInFlight.current || !canInvite) return;
    invitationInFlight.current = true;
    setError("");
    setNotice("");
    setCompanyBusy(true);
    try {
      await api("/api/otyapoint/workforce/registrations?companyId=" + encodeURIComponent(companyId), {
        method: "POST",
        body: JSON.stringify({
          email: inviteEmail.trim().toLowerCase(),
          displayName: inviteName.trim(),
          roleKey: inviteRole,
          branchId: inviteBranch || null,
        }),
      });
      setInviteName("");
      setInviteEmail("");
      setInviteRole("CASHIER");
      setInviteBranch("");
      setNotice("Staff registered. Ask the worker to sign in with their registered email and link their account. Access remains disabled until management approval.");
      await loadCompany(companyId, role, membership?.company_status);
    } catch (reason) {
      // A failed email or registration response can leave a committed pending record. Reconcile by reading, never by replaying the write.
      await loadCompany(companyId, role, membership?.company_status);
      setError((reason instanceof Error ? reason.message : "Could not register the staff member.") + " Review recent registrations before trying again.");
    } finally {
      invitationInFlight.current = false;
      setCompanyBusy(false);
    }
  }

  async function changeStaffStatus(person: Staff, status: "ACTIVE" | "SUSPENDED" | "REVOKED") {
    const reason = (reasons[person.membership_id] || "").trim();
    if (reason.length < 4) {
      setError("Add a short reason before changing staff access.");
      return;
    }
    setError("");
    setNotice("");
    setCompanyBusy(true);
    try {
      await api("/api/otyapoint/workforce/staff/" + encodeURIComponent(person.membership_id) + "/status?companyId=" + encodeURIComponent(companyId), {
        method: "POST",
        body: JSON.stringify({ status, reason }),
      });
      setNotice("Staff membership status updated. Existing work assignments follow the server-side suspension and revocation rules.");
      await loadCompany(companyId, role, membership?.company_status);
    } catch (reasonValue) {
      setError(reasonValue instanceof Error ? reasonValue.message : "Could not update staff access.");
    } finally {
      setCompanyBusy(false);
    }
  }

  const onboarding = onboardingSummary(invitations, staff, Date.now());
  const assignableStaff = staff.filter((person) =>
    person.membership_status === "ACTIVE" && !["OWNER", "ADMIN"].includes(person.role_key),
  );

  async function createWorkAssignment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!companyId) return;
    if (assignmentReason.trim().length < 4) {
      setError("A reason is required for a work-area assignment.");
      return;
    }
    setError("");
    setNotice("");
    setCompanyBusy(true);
    try {
      await api("/api/otyapoint/workforce/assignments?companyId=" + encodeURIComponent(companyId), {
        method: "POST",
        headers: { "idempotency-key": window.crypto.randomUUID() },
        body: JSON.stringify({
          staffMembershipId: assignmentStaff,
          branchId: assignmentBranch,
          workArea: assignmentArea,
          dutyRole: assignmentDuty,
          reason: assignmentReason.trim(),
        }),
      });
      setAssignmentStaff("");
      setAssignmentBranch("");
      setAssignmentReason("");
      setNotice(assignmentArea === "RETAIL"
        ? "Retail work access assigned. It does not grant Mobile Money access."
        : "Mobile Money work access assigned separately from Retail access.");
      await loadCompany(companyId, role, membership?.company_status);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not create the work-area assignment.");
    } finally {
      setCompanyBusy(false);
    }
  }

  async function changeAssignmentStatus(item: StaffAssignment, status: "ACTIVE" | "SUSPENDED" | "REVOKED") {
    const reason = (assignmentReasons[item.id] || "").trim();
    if (reason.length < 4) {
      setError("Add a short reason before changing a work-area assignment.");
      return;
    }
    setError("");
    setNotice("");
    setCompanyBusy(true);
    try {
      await api("/api/otyapoint/workforce/assignments/" + encodeURIComponent(item.id) + "/status?companyId=" + encodeURIComponent(companyId), {
        method: "POST",
        body: JSON.stringify({ status, reason }),
      });
      setNotice("Work-area assignment updated. This change is audited separately from the staff membership.");
      await loadCompany(companyId, role, membership?.company_status);
    } catch (reasonValue) {
      setError(reasonValue instanceof Error ? reasonValue.message : "Could not update the work-area assignment.");
    } finally {
      setCompanyBusy(false);
    }
  }

  async function revokeInvitation(invitation: Invitation) {
    setError("");
    setNotice("");
    setCompanyBusy(true);
    try {
      await api("/api/otyapoint/workforce/invitations/" + encodeURIComponent(invitation.id) + "/revoke?companyId=" + encodeURIComponent(companyId), {
        method: "POST",
        body: JSON.stringify({ reason: "Revoked by an authorized company manager." }),
      });
      setNotice("Pending registration revoked.");
      await loadCompany(companyId, role, membership?.company_status);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not revoke the registration.");
    } finally {
      setCompanyBusy(false);
    }
  }

  async function saveLegalProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!companyId) return;
    setError("");
    setNotice("");
    setCompanyBusy(true);
    try {
      await api<{ data?: LegalProfile }>(
        "/api/otyapoint/governance/legal-profile?companyId=" + encodeURIComponent(companyId),
        {
          method: "PUT",
          body: JSON.stringify({
            registeredName: legalRegisteredName.trim(),
            legalForm,
            jurisdictionCode: "UG",
            incorporationStatus,
            incorporationDocumentId: incorporationStatus === "REGISTERED" ? incorporationDocumentId.trim() : null,
            uraRegistrationStatus,
            uraDocumentId: uraRegistrationStatus === "REGISTERED" ? uraDocumentId.trim() : null,
            pdpoRegistrationStatus,
            pdpoDocumentId: pdpoRegistrationStatus === "REGISTERED" ? pdpoDocumentId.trim() : null,
          }),
        },
      );
      setNotice("Company legal profile saved. Registration claims remain evidence-gated and must be independently verified.");
      await loadCompany(companyId, role, membership?.company_status);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save the company legal profile.");
    } finally {
      setCompanyBusy(false);
    }
  }

  async function activateCompany() {
    if (!companyId) return;
    setError("");
    setNotice("");
    setCompanyBusy(true);
    try {
      await api("/api/otyapoint/governance/activate-company?companyId=" + encodeURIComponent(companyId), {
        method: "POST",
        body: JSON.stringify({
          confirmation: "ACTIVATE",
          reason: "Owner reviewed company governance and operating readiness.",
        }),
      });
      setNotice("Company activated. Operational writes are now available under the existing role, branch and work-area permissions.");
      window.location.reload();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Company activation was blocked by its readiness checks.");
      await loadCompany(companyId, role, membership?.company_status);
    } finally {
      setCompanyBusy(false);
    }
  }

  async function logout() {
    if (session?.sandbox) { window.location.assign("/cdn-cgi/access/logout"); return; }
    try {
      await api("/api/otyapoint/logout", { method: "POST", body: "{}" });
    } finally {
      window.location.assign("/workspace/sign-in");
    }
  }

  if (busy) return <main className="opoint-workspace-theme" data-appearance={appearance} style={page}><div style={panel}>Checking your Otya session…</div></main>;
  if (!session) return <main className="opoint-workspace-theme" data-appearance={appearance} style={page}><section className="opoint-workspace-content" style={content}><div style={panel}><h1>Could not load your workspace</h1><p role="alert" style={muted}>{error || "Check your connection and try again."}</p><div className="opoint-session-actions"><button type="button" onClick={() => window.location.reload()} style={primaryButton}>Try again</button><a href="/workspace/sign-in" style={link}>Sign in</a></div></div></section></main>;

  return (
    <main className="opoint-workspace-theme" data-appearance={appearance} style={page}>
      <header className="opoint-workspace-header" style={topbar}>
        <div style={brandRow}><img src="/otya-master-icon.png" alt="" width={42} height={42} className="opoint-workspace-brand-mark"/><div><strong>Atlas</strong><div style={smallMuted}>{session.sandbox ? "SANDBOX — TEST DATA ONLY" : "BUSINESS WORKSPACE"}</div></div></div>
        <div className="opoint-workspace-account" style={account}>
          <WorkspaceAppearanceControl/>
          <span className="atlas-account-email" title={session.sandbox ? "Sandbox owner" : session.user.email} style={smallMuted}>{session.sandbox ? "Sandbox owner" : session.user.email}</span>
          <button onClick={logout} style={secondaryButton}>Sign out</button>
        </div>
      </header>
      <div className="atlas-workspace-shell">
      {membership && <aside className="atlas-workspace-sidebar">
        <div className="atlas-sidebar-company"><span>Workspace</span><strong>{membership.company_name || membership.company_slug || "Otya"}</strong><small>{role.replace(/_/g," ").toLowerCase()} · {membership.branch_name || "Company access"}</small></div>
        <button type="button" className="atlas-mobile-nav" aria-expanded={mobileNav} aria-controls="atlas-workspace-navigation" onClick={()=>setMobileNav(open=>!open)}><Menu size={20}/> {activeDestination.label}<ChevronRight size={16}/></button>
        <nav id="atlas-workspace-navigation" className={"atlas-workspace-nav" + (mobileNav ? " is-open" : "")} aria-label="Business navigation">
          {Array.from(new Set(destinations.map(item=>item.group))).map(group=><div className="atlas-nav-group" key={group}>
            <p>{group}</p>
            {destinations.filter(item=>item.group===group).map(item=>{const Icon=navigationIcons[item.id];return <a key={item.id} href={workspaceSectionHash(item.id)} aria-current={activeSection===item.id?"page":undefined} onClick={event=>{if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;event.preventDefault();navigate(item.id);}}><Icon size={19} aria-hidden="true"/><span>{item.label}</span>{activeSection===item.id&&<ChevronRight size={16} aria-hidden="true"/>}</a>;})}
          </div>)}
        </nav>
      </aside>}
      <section className="opoint-workspace-content atlas-workspace-main" aria-busy={companyBusy}>
        <div className="opoint-workspace-intro" style={intro}>
          <div><p className="atlas-breadcrumb">Atlas <ChevronRight size={14} aria-hidden="true"/> {membership ? activeDestination.group : "Access"}</p><h1 ref={sectionHeading} tabIndex={-1}>{membership ? activeDestination.label : "Your workspace"}</h1><p style={muted}>{membership ? activeDestination.description : "Sign in with your Otya account to access company operations."}</p></div>
          {membership && <button className="atlas-refresh" disabled={companyBusy} onClick={()=>void loadCompany(companyId,role,membership.company_status)}><RefreshCw size={16} aria-hidden="true"/> {companyBusy?"Refreshing…":"Refresh"}</button>}
          {session.memberships.length > 1 && (
            <select aria-label="Active company" disabled={companyBusy} value={companyId} onChange={(e) => {
              companyLoad.current++;
              setCompanyBusy(true); setCompanyDataReady(false); navigate("overview");
              setBranches([]); setStaff([]); setInvitations([]); setAssignments([]); setStaffAssignments([]);
              setActivationReadiness(null);
              setLegalRegisteredName(""); setLegalForm("UNKNOWN"); setIncorporationStatus("UNVERIFIED"); setIncorporationDocumentId("");
              setUraRegistrationStatus("UNVERIFIED"); setUraDocumentId(""); setPdpoRegistrationStatus("UNVERIFIED"); setPdpoDocumentId("");
              setAssignmentStaff(""); setAssignmentBranch(""); setAssignmentReason(""); setAssignmentReasons({});
              setInviteName(""); setInviteEmail(""); setInviteBranch(""); setReasons({});
              setError(""); setNotice(""); setCompanyId(e.target.value);
            }} style={select}>
              {session.memberships.map((item) => <option key={item.company_id} value={item.company_id}>{item.company_name || item.company_slug || item.company_id}</option>)}
            </select>
          )}
        </div>

        {error && <div role="alert" style={errorBox}>{error}</div>}
        {notice && <div role="status" style={noticeBox}>{notice}</div>}

        {(activeSection === "overview" || !membership) && pendingMemberships.length > 0 && (
          <section style={panel}>
            <div style={sectionHeader}>
              <div><p style={eyebrow}>INVITATIONS</p><h2>Accepted, awaiting activation</h2><p style={muted}>These company memberships are pending review. They become active only after an Owner or Administrator approves them.</p></div>
              <span style={counter}>{pendingMemberships.length} pending</span>
            </div>
            {pendingMemberships.map((item) => (
              <div key={item.membership_id} style={assignmentRow}>
                <div><strong>{item.company_name || item.company_slug}</strong><div style={smallMuted}>{item.display_name} · {item.role_key} · {item.email}</div></div>
                <span style={smallMuted}>{item.status}</span>
              </div>
            ))}
          </section>
        )}

        {session.memberships.length === 0 ? (
          <section style={panel}>
            {session.ownerBootstrapAllowed === true && session.sandbox !== true && session.user.emailVerified === true ? (
              <>
                <h2>Activate your Otya workspace</h2>
                <p style={muted}>Your verified owner account is authorized for a one-time initialization of Otya and its Main branch. No other company can be created.</p>
                <button type="button" disabled={ownerInitializing} style={primaryButton} onClick={async () => {
                  if (ownerInitInFlight.current) return;
                  ownerInitInFlight.current = true;
                  setOwnerInitializing(true); setError("");
                  try {
                    await api("/api/otyapoint/owner/initialize", { method: "POST", body: "{}" });
                    window.location.reload();
                  } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not initialize the workspace."); }
                  finally { ownerInitInFlight.current = false; setOwnerInitializing(false); }
                }}>{ownerInitializing ? "Activating…" : "Activate Otya workspace"}</button>
              </>
            ) : !pendingMembershipsLoaded ? (
              <>
                <h2>Checking staff access</h2>
                <p style={muted}>Atlas could not confirm whether this Otya Account already has a pending company membership.</p>
                <button type="button" onClick={() => window.location.reload()} style={secondaryButton}>Retry company access check</button>
              </>
            ) : pendingMemberships.length > 0 ? (
              <>
                <h2>No active company membership</h2>
                <p style={muted}>Your staff registration is pending approval. An Owner or Administrator must activate it before you can access company operations.</p>
                <p style={muted}>Need to link a staff registration? <a href="/workspace/invitations/accept" style={link}>Link staff registration</a></p>
              </>
            ) : (
              <>
                <h2>Company access required</h2>
                <p style={muted}>Atlas is for authorized Otya staff. Management must register you before you can link your account.</p>
                {!session.user.emailVerified && <p style={muted}>Verify your Otya Account email before linking your registration.</p>}
                <p style={muted}>Already registered by management? <a href="/workspace/invitations/accept" style={link}>Link staff registration</a></p>
              </>
            )}
          </section>
        ) : membership ? (
          <>
            {activeSection === "overview" && <section id="workspace-overview" tabIndex={-1} className="atlas-home">
              {session.sandbox && <div className="atlas-sandbox-notice"><ShieldCheck size={20} aria-hidden="true"/><div><strong>Sandbox · Test data only</strong><p>Real customer payments and production records are not affected here.</p></div></div>}
              <div className="atlas-home-heading"><div><h2>{membership.company_name || membership.company_slug || "Otya"}</h2><p style={muted}>{membership.branch_name || "Company access"} · {role.replace(/_/g," ").toLowerCase()}</p></div><span className="atlas-status">{membership.company_status === "ACTIVE" ? "Active" : membership.company_status === "SETUP" ? "Readiness review" : "Status unavailable"}</span></div>
              {membership.company_status === "SETUP" && <div className="atlas-sandbox-notice atlas-setup-notice"><ShieldCheck size={20} aria-hidden="true"/><div><strong>Company setup is incomplete</strong><p>Some operations are not available until an owner completes the required readiness checks.</p>{destinations.some(item=>item.id==="activation") && <a href={workspaceSectionHash("activation")} onClick={event=>{if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;event.preventDefault();navigate("activation");}}>Review business readiness</a>}</div></div>}
              <div className="atlas-kpis" aria-label="Workspace access summary">
                <article><span>Accessible branches</span><strong>{companyDataReady ? branches.length : "—"}</strong><small>{companyDataReady ? "Available to you" : "Not available yet"}</small></article>
                <article><span>Your work assignments</span><strong>{companyDataReady ? assignments.length : "—"}</strong><small>{companyDataReady ? "Assigned work areas" : "Not available yet"}</small></article>
                {canManageStaff && <article><span>Active staff</span><strong>{companyDataReady ? staff.filter(person=>person.membership_status==="ACTIVE").length : "—"}</strong><small>{companyDataReady ? "Company memberships" : "Not available yet"}</small></article>}
                {canInvite && <article><span>Pending registrations</span><strong>{companyDataReady ? invitations.filter(item=>item.status==="PENDING").length : "—"}</strong><small>{companyDataReady ? "Awaiting account linking" : "Not available yet"}</small></article>}
              </div>
              {homeActions.length > 0 && <section className="atlas-home-card atlas-quick-actions"><h2>Quick actions</h2><div className="atlas-action-grid">
                {homeActions.map(item=>{const Icon=navigationIcons[item.id];return <a className="atlas-action" key={item.id} href={workspaceSectionHash(item.id)} onClick={event=>{if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;event.preventDefault();navigate(item.id);}}><span className="atlas-action-icon"><Icon size={22} aria-hidden="true"/></span><span><strong>{item.label}</strong><small>{item.description}</small></span><ChevronRight size={18} aria-hidden="true"/></a>;})}
              </div></section>}
              <details className="atlas-home-card atlas-overview-details"><summary>Branch access and permissions</summary><div className="atlas-home-details">
                <section className="atlas-home-card"><h2>Branch access</h2>{!companyDataReady ? <p style={muted}>Branch information is loading or unavailable.</p> : branches.length ? branches.map(item=><div key={item.id} style={assignmentRow}><strong>{item.name}</strong><span style={smallMuted}>{[item.town_council,item.district].filter(Boolean).join(", ")}</span></div>):<p style={muted}>No active branches available to you.</p>}</section>
                <section className="atlas-home-card"><h2>Your permissions</h2><p style={muted}>Role: <strong>{role.replace(/_/g," ").toLowerCase() || "Staff"}</strong></p>{!companyDataReady ? <p style={muted}>Assignments are loading or unavailable.</p>:assignments.length ? assignments.map(item=><div key={item.id} style={assignmentRow}><strong>{item.work_area.replace(/_/g," ")}</strong><span style={smallMuted}>{item.duty_role} · {item.branch_name || "Assigned branch"}</span></div>):<p style={muted}>No separate work-area assignments. Company permissions still apply.</p>}</section>
              </div></details>
            </section>}

            {activeSection === "activation" && canManageStaff && membership.company_status === "SETUP" && <section id="workspace-activation" tabIndex={-1} style={panel}>
              <div style={sectionHeader}>
                <div><p style={eyebrow}>COMPANY ACTIVATION</p><h2>Complete setup before operations</h2><p style={muted}>The company remains in SETUP until its legal profile and compliance review are resolved. Staff, registrations, branches and work assignments can be prepared, but operational writes remain blocked.</p></div>
                <span style={counter}>{activationReadiness?.readyToActivate ? "READY" : "SETUP"}</span>
              </div>
              {activationReadiness ? (
                activationReadiness.blockers.length > 0 ? (
                  <div style={{ marginBottom: 16 }}>
                    <h3 style={subheading}>Readiness blockers</h3>
                    {activationReadiness.blockers.map((item) => <div key={item.code} style={assignmentRow}><div><strong>{item.message}</strong><span style={smallMuted}>{item.code}</span></div></div>)}
                  </div>
                ) : <p style={noticeBox}>All current company activation checks pass. Only the Owner can complete activation.</p>
              ) : <p style={muted}>Company activation readiness could not be loaded. Retry the workspace before making changes.</p>}
              <form onSubmit={saveLegalProfile} style={{ display: "grid", gap: 12 }}>
                <h3 style={subheading}>Legal entity and registration review</h3>
                <div style={inviteGrid}>
                  <label style={field}>Registered legal name
                    <input required minLength={2} maxLength={160} value={legalRegisteredName} onChange={(e) => setLegalRegisteredName(e.target.value)} style={textInput} placeholder="Registered name" />
                  </label>
                  <label style={field}>Legal form
                    <select value={legalForm} onChange={(e) => setLegalForm(e.target.value)} style={textInput}>
                      <option value="UNKNOWN">Unresolved</option><option value="COMPANY_LIMITED_BY_SHARES">Company limited by shares</option><option value="COMPANY_LIMITED_BY_GUARANTEE">Company limited by guarantee</option><option value="SOLE_PROPRIETORSHIP">Sole proprietorship</option><option value="PARTNERSHIP">Partnership</option><option value="NGO">NGO</option><option value="OTHER">Other</option>
                    </select>
                  </label>
                  <label style={field}>Incorporation / registration
                    <select value={incorporationStatus} onChange={(e) => setIncorporationStatus(e.target.value)} style={textInput}>
                      <option value="UNVERIFIED">Unverified</option><option value="PENDING">Pending</option><option value="REGISTERED">Registered</option><option value="NOT_REGISTERED">Not registered</option><option value="NOT_APPLICABLE">Not applicable</option>
                    </select>
                  </label>
                  <label style={field}>URA registration
                    <select value={uraRegistrationStatus} onChange={(e) => setUraRegistrationStatus(e.target.value)} style={textInput}>
                      <option value="UNVERIFIED">Unverified</option><option value="PENDING">Pending</option><option value="REGISTERED">Registered</option><option value="NOT_REGISTERED">Not registered</option><option value="NOT_APPLICABLE">Not applicable</option>
                    </select>
                  </label>
                  <label style={field}>PDPO registration
                    <select value={pdpoRegistrationStatus} onChange={(e) => setPdpoRegistrationStatus(e.target.value)} style={textInput}>
                      <option value="UNVERIFIED">Unverified</option><option value="PENDING">Pending</option><option value="REGISTERED">Registered</option><option value="NOT_REGISTERED">Not registered</option><option value="NOT_APPLICABLE">Not applicable</option>
                    </select>
                  </label>
                </div>
                {(incorporationStatus === "REGISTERED" || uraRegistrationStatus === "REGISTERED" || pdpoRegistrationStatus === "REGISTERED") && (
                  <div style={{ border: "1px solid var(--workspace-control-border)", borderRadius: 8, padding: 12 }}>
                    <p style={muted}>Registered classifications require a verified private document in Atlas’s governance register. Enter an existing stored document ID only after the document has been uploaded and independently verified. The API and database reject unsupported registration claims.</p>
                    <div style={inviteGrid}>
                      {incorporationStatus === "REGISTERED" && <label style={field}>Verified incorporation document ID<input required value={incorporationDocumentId} onChange={(e) => setIncorporationDocumentId(e.target.value)} style={textInput}/></label>}
                      {uraRegistrationStatus === "REGISTERED" && <label style={field}>Verified URA document ID<input required value={uraDocumentId} onChange={(e) => setUraDocumentId(e.target.value)} style={textInput}/></label>}
                      {pdpoRegistrationStatus === "REGISTERED" && <label style={field}>Verified PDPO document ID<input required value={pdpoDocumentId} onChange={(e) => setPdpoDocumentId(e.target.value)} style={textInput}/></label>}
                    </div>
                  </div>
                )}
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                  <button type="submit" disabled={companyBusy || legalRegisteredName.trim().length < 2} style={secondaryButton}>{companyBusy ? "Saving…" : "Save legal profile"}</button>
                  {role === "OWNER" && <button type="button" disabled={companyBusy || !activationReadiness?.readyToActivate} onClick={() => void activateCompany()} style={primaryButton}>Activate Otya company</button>}
                </div>
              </form>
              {role !== "OWNER" && <p style={muted}>Administrator can maintain the setup record, but only the company Owner can activate it.</p>}
              <p style={muted}>Do not mark a registration as registered unless a corresponding verified document is on file. Select NOT_APPLICABLE only after confirming the classification is genuinely not applicable.</p>
            </section>}

            {membership.status === "ACTIVE" && ["catalog","purchases","finance"].includes(activeSection) && <div className="opoint-browser-views">
              {activeSection === "catalog" && <div id="workspace-catalog" tabIndex={-1}><ProductCatalog key={companyId} companyId={companyId} canCreate={membership.company_status === "ACTIVE" && ["OWNER","ADMIN","MANAGER"].includes(role)}/></div>}
              {activeSection === "purchases" && <div id="workspace-purchases" tabIndex={-1}><PurchaseLookup key={companyId} companyId={companyId} branches={branches} defaultBranch={membership.branch_id} canCheckout={membership.company_status==="ACTIVE"&&["OWNER","ADMIN","MANAGER"].includes(role)}/></div>}
              {activeSection === "finance" && ["OWNER", "ADMIN", "ACCOUNTANT", "AUDITOR"].includes(role) && <div id="workspace-finance" tabIndex={-1}><FinanceControlPanel key={companyId} companyId={companyId} endpoint="/api/otyapoint/browser-views"/></div>}
            </div>}

            {activeSection === "staff" && canManageStaff && <section id="workspace-staff" tabIndex={-1} style={panel}>
              <div style={sectionHeader}><div><p style={eyebrow}>WORKFORCE</p><h2>Staff directory</h2><p style={muted}>Review linked staff registrations, verify employment and identity through the approved process, then activate access. Assign Retail and Mobile Money duties separately.</p></div><span style={counter}>{companyDataReady ? staff.length : "—"} staff</span></div>
              <div className="atlas-people-tabs" role="group" aria-label="Staff records"><button type="button" aria-pressed={staffView==="access"} onClick={()=>setStaffView("access")}>Account access</button><button type="button" aria-pressed={staffView==="employment"} onClick={()=>setStaffView("employment")}>Employment records</button></div>
              {staffView==="employment" ? <div className="opoint-browser-views atlas-people"><PeopleOperationsPanel key={companyId} companyId={companyId} reason={hrReason} onReasonChange={setHrReason} endpoint="/api/otyapoint/workforce/people" onChanged={()=>loadCompany(companyId,role,membership?.company_status)}/></div> : <>
              <p style={muted}>Pending review: {companyDataReady ? onboarding.review : "—"} · Active: {companyDataReady ? onboarding.active : "—"}. Record a meaningful review reason; do not enter national ID numbers or private documents here.</p>
              {!companyDataReady ? <p role="status" style={muted}>Staff records are loading or unavailable. Return to Overview to refresh.</p> : staff.length === 0 ? <p style={muted}>No staff memberships were returned for this company scope.</p> : (
                <div style={tableWrap} tabIndex={0} role="region" aria-label="Scrollable business records"><table style={table}><thead><tr><th scope="col">STAFF</th><th scope="col">ROLE</th><th scope="col">BRANCH</th><th scope="col">MEMBERSHIP</th><th scope="col">ACCESS CONTROL</th></tr></thead><tbody>
                  {staff.map((person) => <tr key={person.membership_id}>
                    <td><strong>{person.display_name}</strong><div style={smallMuted}>{person.email}</div></td>
                    <td>{person.role_key}</td><td>{person.branch_name || "—"}</td><td>{person.membership_status}</td>
                    <td>{person.role_key !== "OWNER" && !(role === "ADMIN" && person.role_key === "ADMIN") && person.membership_id !== membership?.membership_id && person.membership_status !== "REVOKED" ? (
                      <div style={statusControls}>
                        <input aria-label={"Reason for " + person.display_name} value={reasons[person.membership_id] || ""} onChange={(e) => setReasons((old) => ({ ...old, [person.membership_id]: e.target.value }))} placeholder="Reason (required)" style={reasonInput}/>
                        {person.membership_status !== "ACTIVE" && <button disabled={companyBusy} onClick={() => void changeStaffStatus(person, "ACTIVE")} style={smallButton}>{person.membership_status === "PENDING" ? "Approve & activate" : "Restore access"}</button>}
                        {person.membership_status === "ACTIVE" && <button disabled={companyBusy} onClick={() => void changeStaffStatus(person, "SUSPENDED")} style={smallButton}>Suspend</button>}
                        <button disabled={companyBusy} onClick={() => void changeStaffStatus(person, "REVOKED")} style={dangerButton}>Revoke</button>
                      </div>
                    ) : <span style={smallMuted}>{person.role_key === "OWNER" ? "Owner-protected" : person.membership_id === membership?.membership_id ? "Self-access protected" : "Admin-protected / terminal"}</span>}</td>
                  </tr>)}
                </tbody></table></div>
              )}</>}
            </section>}

            {activeSection === "duties" && canManageStaff && <section id="workspace-duties" tabIndex={-1} style={panel}>
              <div style={sectionHeader}><div><p style={eyebrow}>DUTY SEPARATION</p><h2>Retail and Mobile Money assignments</h2><p style={muted}>A staff job title alone does not grant access. Assign each work area independently.</p></div><span style={counter}>{companyDataReady ? staffAssignments.length : "—"} assignments</span></div>
              <form onSubmit={createWorkAssignment} style={inviteGrid}>
                <label style={field}>Active staff member<select required value={assignmentStaff} onChange={(e) => setAssignmentStaff(e.target.value)} style={textInput}><option value="">Select staff</option>{assignableStaff.map((person) => <option key={person.membership_id} value={person.membership_id}>{person.display_name} · {person.role_key}</option>)}</select></label>
                <label style={field}>Branch<select required value={assignmentBranch} onChange={(e) => setAssignmentBranch(e.target.value)} style={textInput}><option value="">Select branch</option>{branches.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
                <label style={field}>Work area<select value={assignmentArea} onChange={(e) => setAssignmentArea(e.target.value)} style={textInput}><option value="RETAIL">Retail</option><option value="MOBILE_MONEY">Mobile Money</option></select></label>
                <label style={field}>Duty level<select value={assignmentDuty} onChange={(e) => setAssignmentDuty(e.target.value)} style={textInput}><option value="OPERATOR">Operator</option><option value="SUPERVISOR">Supervisor</option><option value="APPROVER">Approver</option><option value="VIEWER">Viewer</option></select></label>
                <label style={field}>Reason<input required minLength={4} maxLength={300} value={assignmentReason} onChange={(e) => setAssignmentReason(e.target.value)} style={textInput} placeholder="Why is this duty assigned?"/></label>
                <button type="submit" disabled={companyBusy || !companyDataReady || assignableStaff.length === 0 || branches.length === 0} style={primaryButton}>{companyBusy ? "Saving…" : "Assign work area"}</button>
              </form>
              <div style={{ marginTop: 20 }}>
                <h3 style={subheading}>Current company work-area assignments</h3>
                {!companyDataReady ? <p role="status" style={muted}>Assignment records are loading or unavailable.</p> : staffAssignments.length === 0 ? <p style={muted}>No work-area assignments have been configured for this company yet.</p> : (
                  <div style={tableWrap} tabIndex={0} role="region" aria-label="Scrollable business records"><table style={table}><thead><tr><th scope="col">STAFF</th><th scope="col">WORK AREA</th><th scope="col">DUTY</th><th scope="col">BRANCH</th><th scope="col">STATUS</th><th scope="col">CONTROL</th></tr></thead><tbody>
                    {staffAssignments.map((item) => <tr key={item.id}>
                      <td><strong>{item.display_name}</strong><div style={smallMuted}>{item.email}</div></td>
                      <td>{item.work_area === "MOBILE_MONEY" ? "Mobile Money" : "Retail"}</td><td>{item.duty_role}</td><td>{item.branch_name}</td><td>{item.status}</td>
                      <td>{item.status !== "REVOKED" ? <div style={statusControls}>
                        <input aria-label={"Reason for assignment " + item.id} value={assignmentReasons[item.id] || ""} onChange={(e) => setAssignmentReasons((old) => ({ ...old, [item.id]: e.target.value }))} placeholder="Reason (required)" style={reasonInput}/>
                        {item.status === "SUSPENDED" && <button disabled={companyBusy} onClick={() => void changeAssignmentStatus(item, "ACTIVE")} style={smallButton}>Resume</button>}
                        {item.status === "ACTIVE" && <button disabled={companyBusy} onClick={() => void changeAssignmentStatus(item, "SUSPENDED")} style={smallButton}>Suspend</button>}
                        <button disabled={companyBusy} onClick={() => void changeAssignmentStatus(item, "REVOKED")} style={dangerButton}>Revoke</button>
                      </div> : <span style={smallMuted}>Terminal</span>}</td>
                    </tr>)}
                  </tbody></table></div>
                )}
              </div>
            </section>}

            {activeSection === "invitations" && canInvite && <section id="workspace-invitations" tabIndex={-1} style={panel}>
              <div style={sectionHeader}><div><p style={eyebrow}>ONBOARDING</p><h2>Staff onboarding</h2><p style={muted}>Register hired staff, let them link their verified Otya Account, review their membership, then assign duties. No invitation email or duplicate account is required.</p></div></div>
              <div className="atlas-onboarding-stages" aria-label="Onboarding progress">
                <article><strong>1. Register</strong><span>{companyDataReady ? onboarding.awaiting : "—"} awaiting account linking</span><small>Use the employee’s own verified email.</small></article>
                <article><strong>2. Review</strong><span>{companyDataReady ? onboarding.review : "—"} pending review</span><a href={workspaceSectionHash("staff")} onClick={event=>{event.preventDefault();navigate("staff");}}>Review staff</a></article>
                <article><strong>3. Assign duties</strong><span>{companyDataReady ? onboarding.active : "—"} active memberships</span><a href={workspaceSectionHash("duties")} onClick={event=>{event.preventDefault();navigate("duties");}}>Manage assignments</a></article>
                <article><strong>Needs attention</strong><span>{companyDataReady ? onboarding.attention : "—"} registration records</span><small>Review expiry or older email records below.</small></article>
              </div>
              <h3 style={subheading}>Register a staff member</h3>
              <form onSubmit={sendInvite} style={inviteGrid}>
                <label style={field}>Full name<input autoComplete="name" required minLength={2} maxLength={120} value={inviteName} onChange={(e) => setInviteName(e.target.value)} style={textInput}/></label>
                <label style={field}>Staff email<input autoComplete="email" required type="email" maxLength={254} value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} style={textInput}/></label>
                <label style={field}>Role<select value={inviteRole} onChange={(e) => setInviteRole(e.target.value)} style={textInput}>
                  <option value="MANAGER">Manager</option><option value="CASHIER">Cashier</option><option value="AGENT">Agent</option><option value="ACCOUNTANT">Accountant</option><option value="AUDITOR">Auditor</option>
                  {role === "OWNER" && <option value="ADMIN">Administrator</option>}
                </select></label>
                <label style={field}>Branch<select value={inviteBranch} onChange={(e) => setInviteBranch(e.target.value)} style={textInput}><option value="">Company / to be assigned</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
                <button type="submit" disabled={companyBusy || !companyDataReady} style={primaryButton}>{companyBusy ? "Saving…" : "Register staff"}</button>
              </form>
              <div style={{ marginTop: 20 }}><h3 style={subheading}>Recent registrations</h3>
                {!companyDataReady ? <p role="status" style={muted}>Registration records are loading or unavailable.</p> : invitations.length === 0 ? <p style={muted}>No registrations yet.</p> : <div style={tableWrap} tabIndex={0} role="region" aria-label="Scrollable business records"><table style={table}><thead><tr><th scope="col">STAFF MEMBER</th><th scope="col">ROLE</th><th scope="col">BRANCH</th><th scope="col">PROGRESS</th><th scope="col">NEXT STEP</th><th scope="col"></th></tr></thead><tbody>
                  {invitations.map((invite) => { const progress=invitationStage(invite, Date.now()); return <tr key={invite.id}><td><strong>{invite.display_name}</strong><div style={smallMuted}>{invite.email}</div></td><td>{invite.role_key}</td><td>{invite.branch_name || "—"}</td><td><strong>{progress.label}</strong></td><td>{progress.detail}</td><td>{invite.status === "PENDING" && <button disabled={companyBusy} onClick={() => void revokeInvitation(invite)} style={dangerButton}>Revoke</button>}</td></tr>; })}
                </tbody></table></div>}
              </div>
            </section>}
          </>
        ) : null}
        {session.sandbox && <p className="atlas-footer">Atlas sandbox · Production execution is disabled.</p>}
      </section>
      </div>
    </main>
  );
}

const page: CSSProperties = { minHeight: "100vh", background: "var(--workspace-bg)", color: "var(--workspace-text)" };
const topbar: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, minHeight: 72, padding: "12px 28px", background: "var(--workspace-bar)", borderBottom: "1px solid var(--workspace-border)" };
const brandRow: CSSProperties = { display: "flex", alignItems: "center", gap: 10, fontSize: 16 };
const smallMuted: CSSProperties = { display: "block", fontSize: 12, color: "var(--workspace-muted)", marginTop: 4 };
const account: CSSProperties = { display: "flex", alignItems: "center", gap: 14 };
const content: CSSProperties = { maxWidth: 1300, margin: "0 auto", padding: "32px 24px" };
const intro: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 18, marginBottom: 22 };
const eyebrow: CSSProperties = { color: "var(--workspace-accent)", fontSize: 9, letterSpacing: 1.4, fontWeight: 800, marginBottom: 8 };
const muted: CSSProperties = { color: "var(--workspace-muted)", fontSize: 14, lineHeight: 1.65, marginTop: 7 };
const panel: CSSProperties = { border: "1px solid var(--workspace-border)", borderRadius: 16, background: "var(--workspace-panel)", padding: "clamp(16px, 2.5vw, 24px)", marginBottom: 16, minWidth: 0 };
const assignmentRow: CSSProperties = { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, borderTop: "1px solid var(--workspace-border)", padding: "10px 0" };
const select: CSSProperties = { background: "var(--workspace-panel)", color: "var(--workspace-text)", border: "1px solid var(--workspace-control-border)", borderRadius: 8, padding: 10, minWidth: 210 };
const sectionHeader: CSSProperties = { display: "flex", justifyContent: "space-between", gap: 14, alignItems: "center", marginBottom: 15 };
const counter: CSSProperties = { color: "var(--workspace-accent)", background: "var(--workspace-soft)", borderRadius: 7, padding: "6px 9px", fontSize: 10, fontWeight: 800, whiteSpace: "nowrap" };
const tableWrap: CSSProperties = { width: "100%", overflowX: "auto" };
const table: CSSProperties = { width: "100%", borderCollapse: "collapse", textAlign: "left", minWidth: 760 };
const statusControls: CSSProperties = { display: "flex", flexWrap: "wrap", gap: 6, minWidth: 260 };
const reasonInput: CSSProperties = { maxWidth: 150, minWidth: 110, border: "1px solid var(--workspace-control-border)", borderRadius: 6, background: "var(--workspace-bg)", color: "var(--workspace-text)", padding: 7, fontSize: 12 };
const smallButton: CSSProperties = { border: "1px solid var(--workspace-control-border)", borderRadius: 6, background: "var(--workspace-soft)", color: "var(--workspace-ink)", padding: "7px 9px", fontSize: 12, minHeight: 40, fontWeight: 700 };
const dangerButton: CSSProperties = { border: "1px solid var(--workspace-danger-line)", borderRadius: 6, background: "var(--workspace-danger-bg)", color: "var(--workspace-danger)", padding: "7px 9px", fontSize: 12, minHeight: 40, fontWeight: 700 };
const inviteGrid: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,170px),1fr))", alignItems: "end", gap: 12 };
const field: CSSProperties = { display: "grid", gap: 6, color: "var(--workspace-ink)", fontSize: 13, fontWeight: 700 };
const textInput: CSSProperties = { minHeight: 44, background: "var(--workspace-bg)", border: "1px solid var(--workspace-control-border)", borderRadius: 7, color: "var(--workspace-text)", padding: "0 10px", minWidth: 0 };
const primaryButton: CSSProperties = { border: 0, borderRadius: 8, background: "var(--workspace-action)", color: "#fff", padding: "11px 13px", fontWeight: 800, fontSize: 13, minHeight: 44 };
const secondaryButton: CSSProperties = { border: "1px solid var(--workspace-control-border)", background: "transparent", color: "var(--workspace-ink)", borderRadius: 7, padding: "8px 10px", fontSize: 12, minHeight: 40, fontWeight: 700 };
const link: CSSProperties = { color: "var(--workspace-accent)" };
const subheading: CSSProperties = { fontSize: 12, marginBottom: 10 };
const errorBox: CSSProperties = { color: "var(--workspace-danger)", background: "var(--workspace-danger-bg)", border: "1px solid var(--workspace-danger-line)", borderRadius: 8, padding: 11, fontSize: 12, marginBottom: 12 };
const noticeBox: CSSProperties = { color: "var(--workspace-notice)", background: "var(--workspace-notice-bg)", border: "1px solid var(--workspace-notice-line)", borderRadius: 8, padding: 11, fontSize: 12, lineHeight: 1.5, marginBottom: 12 };


