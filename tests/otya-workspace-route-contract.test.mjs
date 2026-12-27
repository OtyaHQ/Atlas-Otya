import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const writeRoutes = [
  ["app/api/otyapoint/workforce/invitations/route.ts", "/v1/staff/invitations"],
  ["app/api/otyapoint/workforce/invitations/accept/route.ts", "/v1/staff/invitations/accept"],
  ["app/api/otyapoint/workforce/invitations/[invitationId]/revoke/route.ts", "/v1/staff/invitations/"],
  ["app/api/otyapoint/workforce/staff/[membershipId]/status/route.ts", "/v1/staff/"],
  ["app/api/otyapoint/workforce/assignments/route.ts", "/v1/staff/work-assignments"],
  ["app/api/otyapoint/workforce/assignments/[assignmentId]/status/route.ts", "/v1/staff/work-assignments/"],
];

test("every workforce mutation is same-origin protected and proxies only to its intended API route", () => {
  for (const [path, upstreamPath] of writeRoutes) {
    const source = read(path);
    assert.match(source, /export async function POST[\s\S]*?proxyOpointRequest\(/, path);
    assert.match(source, /requireSameOrigin:\s*true/, path);
    assert.ok(source.includes(upstreamPath), `${path} must map to ${upstreamPath}`);
  }
});

test("invitation acceptance requires a verified identity and creates pending, not active, membership", () => {
  const acceptance = read("backend/src/staff-invitations.mjs");
  assert.match(acceptance, /identity\.emailVerified !== true \|\| !identity\.email/);
  assert.match(acceptance, /INSERT INTO staff_memberships[\s\S]*?'PENDING'/);
  assert.match(acceptance, /membershipStatus: "PENDING"/);
  assert.match(acceptance, /verified account redeemed an email-bound invitation; membership remains pending/i);
});

test("the BFF session lookup reads memberships from Opoint after verifying the OID identity", () => {
  const runtime = read("lib/server/otya-runtime.ts");
  const verify = runtime.indexOf("verifyAccessToken(bindings.OTYA_ID");
  const membershipFetch = runtime.indexOf('new Request(\n      "https://opoint/v1/me"');
  assert.ok(verify >= 0);
  assert.ok(membershipFetch > verify);
  assert.match(runtime, /emailVerified:\s*verified\.body\.email_verified === true/);
  assert.match(runtime, /memberships,\s*ownerBootstrapAllowed: memberships\.length === 0 && responseData\.ownerBootstrapAllowed === true,\s*accessToken/);
});

test("the browser workspace uses same-origin BFF routes and never stores bearer tokens", () => {
  const client = read("app/workspace/workspace-client.tsx");
  assert.match(client, /credentials:\s*"same-origin"/);
  assert.match(client, /fetch\(path/);
  assert.doesNotMatch(client, /localStorage|sessionStorage|Authorization\s*:/);
  assert.doesNotMatch(client, /access_token|refresh_token/);
});

test("server session cookies use host-only secure HttpOnly cookie attributes", () => {
  const runtime = read("lib/server/otya-runtime.ts");
  assert.match(runtime, /const ACCESS_COOKIE = "__Host-otya_access"/);
  assert.match(runtime, /const REFRESH_COOKIE = "__Host-otya_refresh"/);
  assert.match(runtime, /Path=\/; Max-Age=\$\{ACCESS_MAX_AGE\}; Secure; HttpOnly; SameSite=Lax/);
  assert.doesNotMatch(runtime, /Domain=/);
});

test("a verified invitee can redeem an invitation before they have an active company membership", () => {
  const index = read("backend/src/index.mjs");
  const acceptance = index.indexOf("handleStaffInvitationAcceptance(request, env, identity, url, requestId)");
  const activeMembershipList = index.indexOf('url.pathname === "/v1/me"');
  const pendingMembershipList = index.indexOf('url.pathname === "/v1/me/pending-memberships"');
  const membershipGuard = index.indexOf("const membership = await requireMembership(env, identity.userId, companyId)");
  const activationHandler = index.indexOf("handleStaffMembershipStatusManagement(request, env, identity, membership, url, requestId)");

  assert.ok(acceptance >= 0);
  assert.ok(activeMembershipList > acceptance);
  assert.ok(pendingMembershipList > activeMembershipList);
  assert.ok(membershipGuard > pendingMembershipList);
  assert.ok(activationHandler > membershipGuard);
});

test("only the explicitly authorized first owner receives the one-time private company setup", () => {
  const client = read("app/workspace/workspace-client.tsx");
  assert.match(client, /session\.memberships\.length === 0/);
  assert.match(client, /pendingMembershipsLoaded/);
  assert.match(client, /pendingMemberships\.length > 0/);
  assert.match(client, /Company access required/);
  assert.match(client, /Accept your invitation/);
  assert.match(client, /session\.ownerBootstrapAllowed === true/);
  assert.match(client, /legalName: "Otya Core Limited"/);
  assert.match(client, /idempotency-key/);
  const route = read("app/api/otyapoint/company/bootstrap/route.ts");
  assert.match(route, /proxyOpointRequest\(request, "\/v1\/companies"/);
  assert.match(route, /requireSameOrigin: true/);
  assert.match(route, /requireOwnerBootstrap: true/);
  const runtime = read("lib/server/otya-runtime.ts");
  assert.match(runtime, /options\.requireOwnerBootstrap && \(sessionResult\.session\.ownerBootstrapAllowed !== true/);
});
