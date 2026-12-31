import { getOtyaSession, getOtyaWorkerBindings, hasSameOrigin, jsonResponse, readJsonBody } from "@/lib/server/otya-runtime";
import { initializeAtlasOwner } from "@/lib/server/owner-initialization.mjs";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  if (new URL(request.url).origin !== "https://atlas.otya.site" || !hasSameOrigin(request)) {
    return jsonResponse({ error: "owner_initialization_not_authorized" }, 403);
  }
  // A strictly empty JSON object is the only accepted input. No caller can
  // choose the company, branch, legal name, role, or identity.
  const parsed = await readJsonBody(request, 128);
  if ("error" in parsed || Object.keys(parsed.value).length !== 0) {
    return jsonResponse({ error: "invalid_initialization_request" }, 400);
  }
  const lookup = await getOtyaSession(request);
  if ("error" in lookup) return jsonResponse({ error: lookup.error }, lookup.status, lookup.cookieHeaders);
  if (!lookup.authenticated) return jsonResponse({ error: "authentication_required" }, 401, lookup.cookieHeaders);
  const bindings = await getOtyaWorkerBindings();
  const result = await initializeAtlasOwner(request, lookup.session, bindings?.OPOINT_API);
  return jsonResponse(result.body, result.status, lookup.session.cookieHeaders);
}
