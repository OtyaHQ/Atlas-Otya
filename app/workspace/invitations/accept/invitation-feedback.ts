type Feedback = { kind: "accepted" } | { kind: "sign-in" } | { kind: "error"; message: string };
const messages: Record<string, string> = {
  registration_not_found: "No pending staff registration matches this account. Confirm your registered email with management.",
  invitation_email_mismatch: "This invitation belongs to a different verified Otya Account email.",
  invitation_not_found_or_used: "This invitation is invalid, expired, revoked or already used. Check your workspace before requesting another.",
  verified_account_email_required: "Sign in with a verified Otya Account email before accepting.",
  invitation_scope_unavailable: "The company or branch in this invitation is no longer available.",
  company_membership_already_exists: "This account already has a membership. Check your workspace.",
};
const uncertain = "Acceptance could not be confirmed. Check your workspace membership before trying again.";
function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}
export function invitationFeedback(status: number, payload: unknown): Feedback {
  if (status === 401) return { kind: "sign-in" };
  const body = record(payload);
  const data = record(body?.data);
  if (status === 201 && data?.status === "PENDING"
      && typeof data.membershipId === "string" && data.membershipId.trim()
      && typeof data.companyId === "string" && data.companyId.trim()) {
    return { kind: "accepted" };
  }
  const code = body?.error;
  if (status >= 400 && status < 500 && typeof code === "string" && Object.hasOwn(messages, code)) {
    return { kind: "error", message: messages[code] };
  }
  if (status === 429) return { kind: "error", message: "Too many attempts. Wait a moment before trying again." };
  return { kind: "error", message: uncertain };
}
