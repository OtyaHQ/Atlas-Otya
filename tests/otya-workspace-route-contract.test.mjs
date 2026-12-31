import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const writeRoutes = [
  ["app/api/otyapoint/workforce/registrations/route.ts", "/v1/staff/registrations"],
  ["app/api/otyapoint/workforce/registrations/claim/route.ts", "/v1/staff/registrations/claim"],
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

test("ordinary browser workspace never provisions a company; invitations still work", () => {
  const client = read("app/workspace/workspace-client.tsx");
  assert.match(client, /session\.memberships\.length === 0/);
  assert.match(client, /pendingMembershipsLoaded/);
  assert.match(client, /pendingMemberships\.length > 0/);
  assert.match(client, /Company access required/);
  assert.match(client, /Link staff registration/);
  assert.doesNotMatch(client, /bootstrapCompany|FIRST-OWNER SETUP|company\/bootstrap/);
  assert.match(client, /session\.ownerBootstrapAllowed === true && session\.sandbox !== true && session\.user\.emailVerified === true/);
  assert.match(client, /\/api\/otyapoint\/owner\/initialize/);
  const route = read("app/api/otyapoint/company/bootstrap/route.ts");
  assert.match(route, /company_creation_disabled/);
  assert.match(route, /status: 410/);
  assert.doesNotMatch(route, /proxyOpointRequest|\/v1\/companies/);
});

import { eligibleAtlasOwner, initializeAtlasOwner } from "../lib/server/owner-initialization.mjs";

const request = (host="https://atlas.otya.site", origin=host, method="POST") => new Request(host + "/api/otyapoint/owner/initialize", {method,headers:{origin,"sec-fetch-site":"same-origin"}});
const owner = {sandbox:false,ownerBootstrapAllowed:true,identity:{userId:"test-owner",emailVerified:true},memberships:[],accessToken:"synthetic-test-token"};
test("owner initialization fails closed for wrong host, method, origin, unverified user and missing authorization", async () => {
  for (const [req,session] of [[request("https://atlas-staging.otya.site"),owner],[request("https://atlas.otya.site","https://example.test"),owner],[request("https://atlas.otya.site","https://atlas.otya.site","GET"),owner],[request(),{...owner,sandbox:true}],[request(),{...owner,ownerBootstrapAllowed:false}],[request(),{...owner,identity:{...owner.identity,emailVerified:false}}],[request(),{...owner,memberships:[{}]}]]) {
    assert.equal(eligibleAtlasOwner(req,session),false);
    const result=await initializeAtlasOwner(req,session,{fetch(){throw new Error("must not fetch");}});
    assert.equal(result.status,403);
  }
});
test("only fixed Otya business data is sent to the independent private JWT verifier", async () => {
  let calls=0;
  const service={async fetch(req){calls++;assert.equal(req.url,"https://opoint/v1/companies");assert.equal(req.method,"POST");assert.equal(req.headers.get("authorization"),"Bearer synthetic-test-token");assert.equal(req.headers.get("idempotency-key"),"atlas-v1-owner-initialization");assert.deepEqual(await req.json(),{displayName:"Otya",branchName:"Main",ownerName:"Otya Owner"});return new Response(null,{status:201});}};
  assert.deepEqual(await initializeAtlasOwner(request(),owner,service),{status:200,body:{ok:true}});
  assert.equal(calls,1);
  assert.equal((await initializeAtlasOwner(request(),owner,{fetch:async()=>new Response(null,{status:409})})).status,409);
  assert.equal((await initializeAtlasOwner(request(),owner,{fetch:async()=>new Response(null,{status:403})})).status,403);
});
test("owner initialization does not trust caller-selected identity or company values", () => {
  const route=read("app/api/otyapoint/owner/initialize/route.ts");
  assert.match(route,/!hasSameOrigin\(request\)/);
  assert.match(route,/Object\.keys\(parsed\.value\)\.length !== 0/);
  assert.match(route,/await getOtyaSession\(request\)/);
  assert.match(route,/initializeAtlasOwner\(request, lookup\.session, bindings\?\.OPOINT_API\)/);
  assert.match(read("backend/src/index.mjs"),/identity\.userId === authorizedOwnerSubject/);
  assert.doesNotMatch(read("wrangler.toml"),/binding\s*=\s*"OTYAPOINT_BOOTSTRAP_OWNER_ID"/, "routine production releases must not reopen initial owner authorization");
});
