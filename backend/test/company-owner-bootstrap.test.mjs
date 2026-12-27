import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.mjs";
import { createHash } from "node:crypto";

function makeRequest(overrides = {}) {
  return new Request("https://opoint.internal/v1/companies", {
    method: "POST",
    headers: {
      authorization: "Bearer synthetic-oid-token",
      "content-type": "application/json",
      "idempotency-key": "owner-bootstrap-001",
    },
    body: JSON.stringify({
      displayName: "Otya",
      legalName: "Otya Ecosystem",
      branchName: "Main branch",
      ownerName: "Founder",
      ...overrides,
    }),
  });
}

function makeEnv(userId, ownerBinding, options = {}) {
  let databaseTouched = false;
  const database = {
    prepare() {
      databaseTouched = true;
      if (options.rejectDatabaseAccess) throw new Error("database must not be accessed");
      const statement = {
        bind() { return statement; },
        async first() { return options.firstResults?.shift?.() ?? null; },
        async all() { return { results: options.memberships ?? [] }; },
      };
      return statement;
    },
    async batch(statements) {
      databaseTouched = true;
      return statements.map(() => ({ success: true }));
    },
  };

  return {
    env: {
      OID: {
        async fetch() {
          return Response.json({
            ok: true,
            user_id: userId,
            email: "founder@example.invalid",
            email_verified: true,
          });
        },
      },
      DB: database,
      ...(ownerBinding === undefined ? {} : { OTYAPOINT_BOOTSTRAP_OWNER_ID: ownerBinding }),
    },
    wasDatabaseTouched: () => databaseTouched,
  };
}

test("company creation fails closed when no approved first-owner identity is configured", async () => {
  const fixture = makeEnv("founder-oid-subject", undefined, { rejectDatabaseAccess: true });
  const response = await worker.fetch(makeRequest(), fixture.env);
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "owner_bootstrap_not_authorized" });
  assert.equal(fixture.wasDatabaseTouched(), false);
});

test("a verified but non-allowlisted OID identity cannot claim the first company", async () => {
  const fixture = makeEnv("ordinary-verified-user", "approved-founder-oid-subject", { rejectDatabaseAccess: true });
  const response = await worker.fetch(makeRequest(), fixture.env);
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "owner_bootstrap_not_authorized" });
  assert.equal(fixture.wasDatabaseTouched(), false);
});

test("the configured verified founder can create the single company through the idempotent bootstrap path", async () => {
  const fixture = makeEnv("approved-founder-oid-subject", {
    async get() { return "approved-founder-oid-subject"; },
  });
  const response = await worker.fetch(makeRequest(), fixture.env);
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.data.company.status, "SETUP");
  assert.equal(body.data.membership.role, "OWNER");
  assert.equal(body.data.membership.status, "ACTIVE");
  assert.equal(fixture.wasDatabaseTouched(), true);
});

test("a retry of the original first-owner request replays the same company result", async () => {
  const payload = {
    displayName: "Otya",
    legalName: "Otya Ecosystem",
    branchName: "Main branch",
    ownerName: "Founder",
  };
  const fingerprint = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  const stored = {
    company: { id: "company-1", slug: "otya-company-1", displayName: "Otya", legalName: "Otya Ecosystem", status: "SETUP", currency: "UGX", countryCode: "UG" },
    branch: { id: "branch-1", code: "MAIN", name: "Main branch" },
    membership: { id: "owner-1", role: "OWNER", status: "ACTIVE" },
  };
  const fixture = makeEnv("approved-founder-oid-subject", "approved-founder-oid-subject", {
    firstResults: [{ request_fingerprint: fingerprint, response_body_json: JSON.stringify(stored) }],
  });
  const response = await worker.fetch(makeRequest(), fixture.env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.idempotentReplay, true);
  assert.deepEqual(body.data, stored);
  assert.equal(fixture.wasDatabaseTouched(), true);
});

test("an already provisioned company rejects a new first-owner request", async () => {
  const fixture = makeEnv("approved-founder-oid-subject", "approved-founder-oid-subject", {
    firstResults: [null, { id: "existing-company" }],
  });
  const response = await worker.fetch(makeRequest(), fixture.env);
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "company_already_provisioned" });
  assert.equal(fixture.wasDatabaseTouched(), true);
});

test("only the approved owner of an unprovisioned installation sees bootstrap eligibility", async () => {
  const scenarios = [
    ["ordinary-user", "founder", {}, false],
    ["founder", undefined, {}, false],
    ["founder", "founder", { firstResults: [{ id: "already-provisioned" }] }, false],
    ["founder", "founder", { memberships: [{ company_id: "company-1" }] }, false],
    ["founder", "founder", {}, true],
  ];
  for (const [subject, allowlist, options, expected] of scenarios) {
    const { env } = makeEnv(subject, allowlist, options);
    const result = await worker.fetch(new Request("https://opoint.internal/v1/me", {
      headers: { authorization: "Bearer synthetic-oid-token" },
    }), env);
    assert.equal(result.status, 200);
    assert.equal((await result.json()).data.ownerBootstrapAllowed, expected);
  }
});

test("production first-owner setup binds to Otya Core Limited only", async () => {
  for (const data of [
    { displayName: "Another company", legalName: "Another company" },
    { displayName: "Otya Core Limited", legalName: "Another company" },
    { displayName: "Otya Core Limited", legalName: "Otya Core Limited " },
  ]) {
    const fixture = makeEnv("founder", "founder", { rejectDatabaseAccess: true });
    fixture.env.ENVIRONMENT = "production";
    const response = await worker.fetch(makeRequest(data), fixture.env);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "company_identity_mismatch");
    assert.equal(fixture.wasDatabaseTouched(), false);
  }
  const fixture = makeEnv("founder", "founder");
  fixture.env.ENVIRONMENT = "production";
  const response = await worker.fetch(makeRequest({ displayName: "Otya Core Limited", legalName: "Otya Core Limited" }), fixture.env);
  assert.equal(response.status, 201);
  assert.equal((await response.json()).data.company.legalName, "Otya Core Limited");
});
