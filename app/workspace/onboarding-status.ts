export type InvitationRecord = { id?: string; status: string; delivery_status: string; expires_at: string };
export type StaffRecord = { membership_status: string };
export type OnboardingStage = "awaiting" | "attention" | "accepted" | "closed" | "unknown";

// Database status remains authoritative. Expiry display never mutates a record.
export function invitationStage(record: InvitationRecord, now: number): { stage: OnboardingStage; label: string; detail: string } {
  const direct = record.id?.startsWith("registration-v1-") === true;
  if (record.status === "ACCEPTED") return { stage:"accepted", label:direct ? "Account linked" : "Accepted", detail:"Review the staff membership for activation." };
  if (record.status === "REVOKED") return { stage:"closed", label:"Revoked", detail:direct ? "Registration is closed." : "This code cannot be reused." };
  if (record.status === "EXPIRED") return { stage:"closed", label:"Expired", detail:"A new invitation is required." };
  if (record.status !== "PENDING") return { stage:"unknown", label:"Status unavailable", detail:"Refresh before taking action." };
  const expiry=Date.parse(record.expires_at);
  if (!Number.isFinite(expiry)) return { stage:"attention", label:"Check expiry", detail:"Refresh and verify the record before proceeding." };
  if (expiry <= now) return { stage:"attention", label:direct ? "Registration expired" : "Code expired", detail:"Revoke this pending record before sending a replacement." };
  if (direct) return { stage:"awaiting", label:"Awaiting account linking", detail:"Employee signs in with the registered verified email; no invitation email is needed." };
  if (record.delivery_status === "FAILED") return { stage:"attention", label:"Email failed", detail:"Check the address and delivery service, then revoke before reissuing." };
  if (record.delivery_status === "SENT") return { stage:"awaiting", label:"Awaiting acceptance", detail:"Email accepted by the delivery service; inbox delivery is not confirmed." };
  return { stage:"attention", label:"Delivery unconfirmed", detail:"Refresh before revoking or reissuing. Do not send another invitation yet." };
}

export function onboardingSummary(invitations: readonly InvitationRecord[], staff: readonly StaffRecord[], now: number) {
  const stages=invitations.map(record=>invitationStage(record,now).stage);
  return {
    awaiting:stages.filter(stage=>stage==="awaiting").length,
    attention:stages.filter(stage=>stage==="attention" || stage==="unknown").length,
    review:staff.filter(person=>person.membership_status==="PENDING").length,
    active:staff.filter(person=>person.membership_status==="ACTIVE").length,
  };
}
