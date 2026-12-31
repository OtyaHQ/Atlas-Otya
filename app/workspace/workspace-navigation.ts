export type WorkspaceSection = "overview" | "catalog" | "purchases" | "finance" | "staff" | "duties" | "invitations" | "activation";
type Access = { active: boolean; manage: boolean; finance: boolean; setup: boolean };
export type WorkspaceDestination = { id: WorkspaceSection; label: string; group: string; description: string };
const entries: WorkspaceDestination[] = [
  {id:"overview", label:"Overview", group:"Workspace", description:"Your business at a glance"},
  {id:"catalog", label:"Products", group:"Business operations", description:"Find products, SKUs and retail prices"},
  {id:"purchases", label:"Sales & transactions", group:"Business operations", description:"Record sales and review transaction history"},
  {id:"finance", label:"Finance", group:"Business operations", description:"Review money, expenses and reconciliation"},
  {id:"staff", label:"Staff", group:"Team & access", description:"Review staff memberships and access"},
  {id:"duties", label:"Work assignments", group:"Team & access", description:"Manage Retail and Mobile Money duties"},
  {id:"invitations", label:"Onboarding", group:"Team & access", description:"Register staff and track onboarding progress"},
  {id:"activation", label:"Business readiness", group:"Administration", description:"Review existing company readiness"},
];
export function workspaceDestinations(access:Access): WorkspaceDestination[] {
  return entries.filter(entry => {
    switch(entry.id) {
      case "overview": return true;
      case "catalog": case "purchases": return access.active;
      case "finance": return access.active && access.finance;
      case "staff": case "duties": case "invitations": return access.manage;
      case "activation": return access.manage && access.setup;
    }
  });
}
export function resolveWorkspaceSection(hash:string,destinations:readonly WorkspaceDestination[]):WorkspaceSection {
  const id=hash.startsWith("#workspace-")?hash.slice(11):"overview";
  return destinations.find(item=>item.id===id)?.id ?? "overview";
}
export function workspaceSectionHash(section:WorkspaceSection):string { return "#workspace-"+section; }
export function requireWorkspaceList<T>(reply:{data?:T[]}):T[] {
  if (!Array.isArray(reply.data) || reply.data.some(row=>!row || typeof row!=="object" || Array.isArray(row))) {
    throw new Error("Some workspace records could not be loaded. Refresh to try again.");
  }
  return reply.data;
}

// Home is an overview, not a mirror of the entire navigation. Secondary
// workforce and setup tools remain available through their own destinations.
export function workspaceHomeActions(destinations: readonly WorkspaceDestination[]): WorkspaceDestination[] {
  const primary: WorkspaceSection[] = ["purchases", "catalog", "finance", "staff"];
  return primary.flatMap(id => destinations.filter(item => item.id === id));
}
