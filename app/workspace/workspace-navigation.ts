export type WorkspaceSection = "overview" | "catalog" | "purchases" | "finance" | "staff" | "duties" | "invitations" | "activation";
type Access = { active: boolean; manage: boolean; finance: boolean; setup: boolean };
export type WorkspaceDestination = { id: WorkspaceSection; label: string; group: string; description: string };
const entries: WorkspaceDestination[] = [
  {id:"overview", label:"Overview", group:"Workspace", description:"Choose a task or review your access"},
  {id:"catalog", label:"Products", group:"Operations", description:"Find products, SKUs and retail prices"},
  {id:"purchases", label:"Sales & receipts", group:"Operations", description:"Find a sale and verify its payment record"},
  {id:"finance", label:"Finance", group:"Operations", description:"Review money, expenses and reconciliation"},
  {id:"staff", label:"Staff", group:"Team", description:"Review staff memberships and access"},
  {id:"duties", label:"Work assignments", group:"Team", description:"Assign retail and mobile-money duties"},
  {id:"invitations", label:"Staff registration", group:"Team", description:"Register employees and review access status"},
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
