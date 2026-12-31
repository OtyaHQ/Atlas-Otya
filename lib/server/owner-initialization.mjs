// No tenant setup form, arbitrary company data, or caller-supplied identity.
// The server-only BFF verifies the session and the private API independently
// re-verifies the JWT and compares its subject with the bound owner allowlist.
export function eligibleAtlasOwner(request, session) {
  const url = new URL(request.url);
  return url.origin === "https://atlas.otya.site" &&
    request.method === "POST" && request.headers.get("origin") === url.origin &&
    (!request.headers.get("sec-fetch-site") || request.headers.get("sec-fetch-site") === "same-origin") &&
    session?.sandbox !== true && session?.ownerBootstrapAllowed === true &&
    session?.identity?.emailVerified === true && typeof session.identity.userId === "string" &&
    Array.isArray(session.memberships) && session.memberships.length === 0;
}

export async function initializeAtlasOwner(request, session, service) {
  if (!eligibleAtlasOwner(request, session)) return { status: 403, body: { error: "owner_initialization_not_authorized" } };
  if (!service?.fetch || typeof session.accessToken !== "string" || !session.accessToken) return { status: 503, body: { error: "company_service_unavailable" } };
  try {
    const response = await service.fetch(new Request("https://opoint/v1/companies", {
      method: "POST",
      headers: { authorization: `Bearer ${session.accessToken}`, "content-type": "application/json", accept: "application/json", "idempotency-key": "atlas-v1-owner-initialization" },
      body: JSON.stringify({ displayName: "Otya", branchName: "Main", ownerName: "Otya Owner" }),
      signal: AbortSignal.timeout(8000),
      redirect: "manual",
    }));
    if (response.status === 201 || response.status === 200) return { status: 200, body: { ok: true } };
    if (response.status === 401 || response.status === 403 || response.status === 409) return { status: response.status, body: { error: "owner_initialization_not_applied" } };
    return { status: 503, body: { error: "company_service_unavailable" } };
  } catch {
    return { status: 503, body: { error: "company_service_unavailable" } };
  }
}
