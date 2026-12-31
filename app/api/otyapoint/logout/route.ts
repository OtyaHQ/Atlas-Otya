import {
  appendClearedSessionCookies,
  getOtyaWorkerBindings,
  hasSameOrigin,
  jsonResponse,
  readCookie,
  REFRESH_COOKIE,
} from "@/lib/server/otya-runtime";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  if (!hasSameOrigin(request)) {
    return jsonResponse({ error: "same_origin_required" }, 403);
  }

  const refreshToken = readCookie(request, REFRESH_COOKIE);
  if (refreshToken) {
    const bindings = await getOtyaWorkerBindings(request);
    if (!bindings?.OTYA_ID) {
      return jsonResponse({ error: "identity_service_unavailable" }, 503);
    }

    let upstream: Response;
    try {
      upstream = await bindings.OTYA_ID.fetch(new Request("https://auth/auth/logout", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ refresh_token: refreshToken }),
        signal: AbortSignal.timeout(8_000),
      }));
    } catch {
      return jsonResponse({ error: "session_revocation_unavailable" }, 503);
    }

    // An invalid or expired refresh token is already unusable. For other
    // failures, keep the cookies so the caller can retry server-side revocation.
    if (!upstream.ok && upstream.status !== 401) {
      return jsonResponse({ error: "session_revocation_unavailable" }, upstream.status >= 500 ? 503 : 502);
    }
  }

  const headers = new Headers();
  appendClearedSessionCookies(headers);
  return jsonResponse({ ok: true }, 200, headers);
}
