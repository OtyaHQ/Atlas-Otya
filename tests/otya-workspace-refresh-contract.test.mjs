import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseRefreshResponse } from "../lib/server/refresh-response.mjs";

test("temporary OID failures are retryable and do not invalidate a refresh credential", async () => {
  for (const status of [302, 400, 403, 404, 408, 425, 429, 500, 502, 503, 504]) {
    const result = await parseRefreshResponse(new Response("unavailable", { status }));
    assert.deepEqual(result, { kind: "transient" }, `status ${status}`);
  }
});

test("invalid or expired refresh credentials are distinguishable from service failures", async () => {
  for (const status of [401]) {
    const result = await parseRefreshResponse(new Response("invalid", { status }));
    assert.deepEqual(result, { kind: "invalid" }, `status ${status}`);
  }
});

test("a valid refresh response returns only the new access token", async () => {
  const result = await parseRefreshResponse(new Response(JSON.stringify({ access_token: "new-access" }), {
    status: 200,
    headers: { "content-type": "application/json" },
  }));
  assert.deepEqual(result, { kind: "success", accessToken: "new-access" });
});

test("a malformed successful response is retryable rather than clearing the session", async () => {
  const result = await parseRefreshResponse(new Response("not-json", { status: 200 }));
  assert.deepEqual(result, { kind: "transient" });
});

test("workspace session preserves cookies before returning 503 for transient OID refresh failures", () => {
  const runtime = readFileSync(new URL("../lib/server/otya-runtime.ts", import.meta.url), "utf8");
  const refresh = runtime.indexOf("const refreshResult = await refreshAccessToken");
  const transientGuard = runtime.indexOf('if (refreshResult.kind === "transient")', refresh);
  const invalidGuard = runtime.indexOf('if (refreshResult.kind === "invalid")', refresh);
  const cookieClear = runtime.indexOf("appendClearedSessionCookies(cookieHeaders)", invalidGuard);
  const accessTokenUse = runtime.indexOf("accessToken = refreshResult.accessToken", invalidGuard);

  assert.ok(refresh >= 0);
  assert.ok(transientGuard > refresh);
  assert.ok(invalidGuard > transientGuard);
  assert.ok(cookieClear > invalidGuard);
  assert.ok(accessTokenUse > invalidGuard);
  assert.match(runtime.slice(transientGuard, invalidGuard), /identity_service_unavailable/);
});

test("workspace section shortcuts follow the same membership and role checks as their targets", () => {
  const source = readFileSync(new URL("../app/workspace/workspace-client.tsx", import.meta.url), "utf8");
  for (const id of ["overview", "activation", "catalog", "finance", "staff", "duties", "invitations"]) {
    assert.ok(source.includes('href="#workspace-' + id + '"'));
    assert.ok(source.includes('id="workspace-' + id + '"'));
  }
  assert.ok(source.includes('membership.status === "ACTIVE" && ["OWNER", "ADMIN", "ACCOUNTANT", "AUDITOR"].includes(role) && <a href="#workspace-finance"'));
  assert.ok(source.includes('canManageStaff && <><a href="#workspace-staff"'));
  assert.ok(source.includes('canInvite && <a href="#workspace-invitations"'));
});


test("valid rotation returns both credentials; blank access is transient", async () => {
  assert.deepEqual(await parseRefreshResponse(Response.json({access_token:"renewed",refresh_token:"rotated"})), {kind:"success",accessToken:"renewed",refreshToken:"rotated"});
  assert.deepEqual(await parseRefreshResponse(Response.json({access_token:"  "})), {kind:"transient"});
});
