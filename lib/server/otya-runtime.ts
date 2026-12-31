import "server-only";
import { parseRefreshResponse } from "./refresh-response.mjs";
import { readJsonObject } from "../../backend/src/http-input.mjs";

export const ACCESS_COOKIE = "__Host-otya_access";
export const REFRESH_COOKIE = "__Host-otya_refresh";
const ACCESS_MAX_AGE = 15 * 60;
const REFRESH_MAX_AGE = 30 * 24 * 60 * 60;
const IDENTITY_TIMEOUT_MS = 8_000;

type ServiceBinding = { fetch(request: Request): Promise<Response> };

export type OtyaWorkerBindings = {
  OTYA_ID?: ServiceBinding;
  ATLAS_STAGING_OID_ENABLED?: string;
  OID_STAGING_DASHBOARD_TOKEN?: string;
  OPOINT_API?: ServiceBinding;
};

type JsonRecord = Record<string, unknown>;

type AuthIdentity = {
  userId: string;
  email: string;
  emailVerified: boolean;
};

export type OtyaSession = {
  identity: AuthIdentity;
  memberships: JsonRecord[];
  ownerBootstrapAllowed?: boolean;
  sandbox?: boolean;
  sandboxAccess?: boolean;
  accessToken: string;
  refreshToken: string;
  cookieHeaders: Headers;
};

export type SessionLookup =
  | { authenticated: true; session: OtyaSession }
  | { authenticated: false; cookieHeaders: Headers }
  | { error: string; status: number; cookieHeaders: Headers };

export function jsonResponse(
  body: unknown,
  status = 200,
  headers?: HeadersInit,
): Response {
  const out = new Headers(headers);
  out.set("content-type", "application/json; charset=utf-8");
  out.set("cache-control", "private, no-store, max-age=0");
  out.set("pragma", "no-cache");
  out.set("x-content-type-options", "nosniff");
  out.set("referrer-policy", "same-origin");
  return new Response(JSON.stringify(body), { status, headers: out });
}

export function appendSessionCookies(
  headers: Headers,
  accessToken: string,
  refreshToken: string,
): void {
  headers.append(
    "set-cookie",
    `${ACCESS_COOKIE}=${encodeURIComponent(accessToken)}; Path=/; Max-Age=${ACCESS_MAX_AGE}; Secure; HttpOnly; SameSite=Lax`,
  );
  headers.append(
    "set-cookie",
    `${REFRESH_COOKIE}=${encodeURIComponent(refreshToken)}; Path=/; Max-Age=${REFRESH_MAX_AGE}; Secure; HttpOnly; SameSite=Lax`,
  );
}

export function appendClearedSessionCookies(headers: Headers): void {
  const expires = "Thu, 01 Jan 1970 00:00:00 GMT";
  headers.append(
    "set-cookie",
    `${ACCESS_COOKIE}=; Path=/; Max-Age=0; Expires=${expires}; Secure; HttpOnly; SameSite=Lax`,
  );
  headers.append(
    "set-cookie",
    `${REFRESH_COOKIE}=; Path=/; Max-Age=0; Expires=${expires}; Secure; HttpOnly; SameSite=Lax`,
  );
}

export function readCookie(request: Request, name: string): string {
  const cookieHeader = request.headers.get("cookie") || "";
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    const raw = part.slice(separator + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return "";
    }
  }
  return "";
}

export function hasSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  if (!origin || (fetchSite && fetchSite !== "same-origin")) return false;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

export async function readJsonBody(
  request: Request,
  maxBytes = 4_096,
): Promise<{ value: JsonRecord } | { error: string; status: number }> {
  return readJsonObject(request, maxBytes);
}

export async function getOtyaWorkerBindings(request?: Request): Promise<OtyaWorkerBindings | null> {
  try {
    // This module exists in the Cloudflare Workers runtime. webpackIgnore keeps
    // the legacy Node/Next build from attempting to bundle a Workers-only module;
    // @vite-ignore leaves the built-in specifier for the Workers runtime.
    const runtime = await import(
      /* webpackIgnore: true */
      /* @vite-ignore */
      "cloudflare:workers"
    );
    const env = runtime.env as OtyaWorkerBindings | undefined;
    if (!env) return null;
    if (request && isAtlasSandboxHost(request) && env.ATLAS_STAGING_OID_ENABLED === "true") {
      const token = env.OID_STAGING_DASHBOARD_TOKEN;
      const binding = env.OTYA_ID;
      // Never forward a browser-supplied gate header or use production credentials.
      if (!binding || typeof token !== "string" || token.length < 32 || token.length > 128) return {...env,OTYA_ID:undefined};
      return {...env, OTYA_ID:{fetch(upstream) {
        const headers = new Headers(upstream.headers);
        headers.set("x-oid-staging-dashboard-token",token);
        return binding.fetch(new Request(upstream,{headers}));
      }}};
    }
    return env;
  } catch {
    return null;
  }
}

async function readJson(response: Response): Promise<JsonRecord> {
  try {
    const value: unknown = await response.json();
    return value && typeof value === "object" && !Array.isArray(value)
      ? value as JsonRecord
      : {};
  } catch {
    return {};
  }
}

async function verifyAccessToken(
  auth: ServiceBinding,
  accessToken: string,
): Promise<{ response: Response; body: JsonRecord }> {
  const response = await auth.fetch(new Request("https://auth/auth/verify", {
    method: "GET",
    headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
    signal: AbortSignal.timeout(IDENTITY_TIMEOUT_MS),
      redirect: "manual",
  }));
  return { response, body: await readJson(response) };
}

async function refreshAccessToken(
  auth: ServiceBinding,
  refreshToken: string,
): Promise<Awaited<ReturnType<typeof parseRefreshResponse>>> {
  const response = await auth.fetch(new Request("https://auth/auth/refresh", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ refresh_token: refreshToken }),
    signal: AbortSignal.timeout(IDENTITY_TIMEOUT_MS),
      redirect: "manual",
  }));
  return parseRefreshResponse(response);
}

export function isAtlasSandboxHost(request: Request): boolean {
  try { const url = new URL(request.url); return url.protocol === "https:" && url.hostname === "atlas-staging.otya.site" && !url.port; }
  catch { return false; }
}

// An Access assertion is forwarded only on the exact sandbox hostname and only
// to the staging Atlas service binding. It is never an OID token or browser cookie.
async function getSandboxSession(request: Request, binding: ServiceBinding, cookieHeaders: Headers): Promise<SessionLookup> {
  // Access may deliver the application JWT as a header or as its host cookie.
  // Only the private Atlas backend authenticates it (signature, audience,
  // issuer, approved identity). A cookie is never accepted as proof by itself.
  const headerAssertion = request.headers.get("cf-access-jwt-assertion") || "";
  let assertion = headerAssertion;
  if (!assertion) {
    const cookieParts = (request.headers.get("cookie") || "").split(";").filter(part => part.trim().startsWith("CF_Authorization="));
    if (cookieParts.length !== 1) return { authenticated: false, cookieHeaders };
    assertion = readCookie(request, "CF_Authorization");
    if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(assertion)) return { authenticated: false, cookieHeaders };
  }
  if (assertion.length > 8185) return { authenticated: false, cookieHeaders };
  try {
    const response = await binding.fetch(new Request("https://opoint/v1/me", {
      method: "GET", headers: { authorization: `Bearer ${assertion}`, accept: "application/json" },
      signal: AbortSignal.timeout(IDENTITY_TIMEOUT_MS),
      redirect: "manual",
    }));
    if ([401,403].includes(response.status)) return {authenticated:false,cookieHeaders};
    if (!response.ok) return {error:"sandbox_unavailable",status:503,cookieHeaders};
    const body = await readJson(response);
    const data = body.data as JsonRecord | undefined;
    if(data?.userId !== "synthetic-owner" || data.email !== "owner@local.invalid" ||
       !Array.isArray(data.memberships) || data.memberships.length !== 1 ||
       data.memberships[0]?.company_slug !== "otya-sandbox" || data.memberships[0]?.role_key !== "OWNER" ||
       data.memberships[0]?.status !== "ACTIVE") return {error:"sandbox_identity_invalid",status:503,cookieHeaders};
    return {authenticated:true,session:{identity:{userId:"synthetic-owner",email:"owner@local.invalid",emailVerified:true},
      memberships:data.memberships as JsonRecord[],sandbox:true,sandboxAccess:true,ownerBootstrapAllowed:false,accessToken:assertion,refreshToken:"",cookieHeaders}};
  } catch {return {error:"sandbox_unavailable",status:503,cookieHeaders};}
}

export function usesSandboxAccess(request: Request, bindings: OtyaWorkerBindings | null): boolean {
  return isAtlasSandboxHost(request) && bindings?.ATLAS_STAGING_OID_ENABLED !== "true";
}

export async function getOtyaSession(request: Request): Promise<SessionLookup> {
  const cookieHeaders = new Headers();
  const bindings = await getOtyaWorkerBindings(request);
  if (usesSandboxAccess(request,bindings)) {
    if (!bindings?.OPOINT_API?.fetch) return {error:"sandbox_unavailable",status:503,cookieHeaders};
    return getSandboxSession(request,bindings.OPOINT_API,cookieHeaders);
  }
  if (!bindings?.OTYA_ID?.fetch || !bindings?.OPOINT_API?.fetch) {
    return { error: "cloudflare_service_bindings_unavailable", status: 503, cookieHeaders };
  }

  let refreshToken = readCookie(request, REFRESH_COOKIE);
  let accessToken = readCookie(request, ACCESS_COOKIE);
  let verified: { response: Response; body: JsonRecord } | null = null;
  let refreshed = false;

  if (accessToken) {
    try {
      verified = await verifyAccessToken(bindings.OTYA_ID!, accessToken);
    } catch {
      return { error: "identity_service_unavailable", status: 503, cookieHeaders };
    }
  }

  if (!verified || !verified.response.ok) {
    if (verified && ![401, 403].includes(verified.response.status)) {
      return { error: "identity_service_unavailable", status: 503, cookieHeaders };
    }
    if (!refreshToken) {
      appendClearedSessionCookies(cookieHeaders);
      return { authenticated: false, cookieHeaders };
    }
    try {
      const refreshResult = await refreshAccessToken(bindings.OTYA_ID!, refreshToken);
      if (refreshResult.kind === "transient") {
        return { error: "identity_service_unavailable", status: 503, cookieHeaders };
      }
      if (refreshResult.kind === "invalid") {
        appendClearedSessionCookies(cookieHeaders);
        return { authenticated: false, cookieHeaders };
      }
      accessToken = refreshResult.accessToken;
      refreshToken = refreshResult.refreshToken ?? refreshToken;
      refreshed = true;
      verified = await verifyAccessToken(bindings.OTYA_ID!, accessToken);
      if (!verified.response.ok) {
        if (![401, 403].includes(verified.response.status)) {
          appendSessionCookies(cookieHeaders, accessToken, refreshToken);
          return { error: "identity_service_unavailable", status: 503, cookieHeaders };
        }
        appendClearedSessionCookies(cookieHeaders);
        return { authenticated: false, cookieHeaders };
      }
    } catch {
      if (refreshed) appendSessionCookies(cookieHeaders, accessToken, refreshToken);
      return { error: "identity_service_unavailable", status: 503, cookieHeaders };
    }
  }

  const userId = typeof verified.body.user_id === "string" ? verified.body.user_id : "";
  const email = typeof verified.body.email === "string" ? verified.body.email : "";
  if (verified.body.ok !== true || !userId || !email || typeof verified.body.email_verified !== "boolean") {
    if (refreshed) appendSessionCookies(cookieHeaders, accessToken, refreshToken);
    return { error: "identity_response_invalid", status: 503, cookieHeaders };
  }
  if (verified.body.email_verified !== true) {
    appendClearedSessionCookies(cookieHeaders);
    return { authenticated: false, cookieHeaders };
  }

  if (refreshed) appendSessionCookies(cookieHeaders, accessToken, refreshToken);

  try {
    const membershipResponse = await bindings.OPOINT_API!.fetch(new Request(
      "https://opoint/v1/me",
      {
        method: "GET",
        headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
        signal: AbortSignal.timeout(IDENTITY_TIMEOUT_MS),
      redirect: "manual",
      },
    ));
    if (!membershipResponse.ok) {
      return {
        error: membershipResponse.status >= 500 ? "company_service_unavailable" : "company_membership_lookup_failed",
        status: membershipResponse.status >= 500 ? 503 : membershipResponse.status,
        cookieHeaders,
      };
    }
    const membershipBody = await readJson(membershipResponse);
    const responseData = membershipBody.data && typeof membershipBody.data === "object"
      ? membershipBody.data as JsonRecord
      : {};
    if (responseData.userId !== userId || !Array.isArray(responseData.memberships) ||
        responseData.memberships.some(member => !member || typeof member !== "object" || Array.isArray(member))) {
      return { error: "company_response_invalid", status: 503, cookieHeaders };
    }
    const memberships = responseData.memberships as JsonRecord[];
    const sandbox = isAtlasSandboxHost(request);
    if (sandbox && (userId !== "synthetic-owner" || memberships.length !== 1 || memberships[0].company_slug !== "otya-sandbox" || memberships[0].role_key !== "OWNER" || memberships[0].status !== "ACTIVE")) {
      appendClearedSessionCookies(cookieHeaders);
      return {authenticated:false,cookieHeaders};
    }

    return {
      authenticated: true,
      session: {
        identity: {
          userId,
          email: sandbox ? "owner@local.invalid" : email,
          emailVerified: verified.body.email_verified === true,
        },
        sandbox,
        ...(sandbox ? {sandboxAccess:false} : {}),
        memberships,
        ownerBootstrapAllowed: memberships.length === 0 && responseData.ownerBootstrapAllowed === true,
        accessToken,
        refreshToken,
        cookieHeaders,
      },
    };
  } catch {
    return { error: "company_service_unavailable", status: 503, cookieHeaders };
  }
}

export async function proxyOpointRequest(
  request: Request,
  path: string,
  options: { requireSameOrigin?: boolean; maxBodyBytes?: number } = {},
): Promise<Response> {
  if (options.requireSameOrigin && !hasSameOrigin(request)) {
    return jsonResponse({ error: "same_origin_required" }, 403);
  }

  const sessionResult = await getOtyaSession(request);
  if ("error" in sessionResult) {
    return jsonResponse({ error: sessionResult.error }, sessionResult.status, sessionResult.cookieHeaders);
  }
  if (!sessionResult.authenticated) {
    const headers = new Headers(sessionResult.cookieHeaders);
    return jsonResponse({ error: "authentication_required" }, 401, headers);
  }

  const bindings = await getOtyaWorkerBindings();
  if (!bindings?.OPOINT_API) {
    return jsonResponse({ error: "company_service_unavailable" }, 503, sessionResult.session.cookieHeaders);
  }

  let body: string | undefined;
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    const parsed = await readJsonBody(request, options.maxBodyBytes ?? 8_192);
    if ("error" in parsed) {
      return jsonResponse({ error: parsed.error }, parsed.status, sessionResult.session.cookieHeaders);
    }
    body = JSON.stringify(parsed.value);
  }

  const sourceUrl = new URL(request.url);
  const target = new URL(`https://opoint${path}`);
  target.search = sourceUrl.search;
  const headers = new Headers({
    authorization: `Bearer ${sessionResult.session.accessToken}`,
    accept: "application/json",
  });
  if (body !== undefined) headers.set("content-type", "application/json");
  const idempotencyKey = request.headers.get("idempotency-key") || "";
  if (/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
    headers.set("idempotency-key", idempotencyKey);
  }

  try {
    const upstream = await bindings.OPOINT_API.fetch(new Request(target, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(IDENTITY_TIMEOUT_MS),
      redirect: "manual",
    }));
    const responseHeaders = new Headers(sessionResult.session.cookieHeaders);
    responseHeaders.set("cache-control", "private, no-store, max-age=0");
    responseHeaders.set("content-type", upstream.headers.get("content-type") || "application/json; charset=utf-8");
    responseHeaders.set("x-content-type-options", "nosniff");
    responseHeaders.set("referrer-policy", "same-origin");
    // HTTP bodyless responses (including a successful 204 write) must not be reconstructed with an empty string body.
    const noBody = method === "HEAD" || [204, 205, 304].includes(upstream.status);
    return new Response(noBody ? null : await upstream.text(), { status: upstream.status, headers: responseHeaders });
  } catch {
    return jsonResponse({ error: "company_service_unavailable" }, 503, sessionResult.session.cookieHeaders);
  }
}

