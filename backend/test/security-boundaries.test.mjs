import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/index.mjs";

const activeMembership = {
  membership_id: "membership-1",
  company_id: "company-otya",
  branch_id: "branch-main",
  display_name: "Synthetic Attendant",
  email: "attendant@example.invalid",
  role_key: "ATTENDANT",
  status: "ACTIVE",
  company_name: "Synthetic Otya",
};

const activeAssignment = {
  id: "assignment-1",
  company_id: "company-otya",
  staff_membership_id: "membership-1",
  branch_id: "branch-main",
  work_area: "RETAIL",
  duty_role: "OPERATOR",
  status: "ACTIVE",
};

function makeEnv(options = {}) {
  const calls = { identity: [], queries: [], phone: [] };
  const userId = options.userId ?? "user-otya-a";
  const membership = options.membership === undefined ? activeMembership : options.membership;
  const assignment = options.assignment === undefined ? activeAssignment : options.assignment;

  const env = {
    OID: {
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname.startsWith("/internal/opoint/phone/")) {
          calls.phone.push({
            url: request.url,
            method: request.method,
            hasAuthorization: Boolean(request.headers.get("authorization")),
            service: request.headers.get("x-otya-service"),
            serviceToken: request.headers.get("x-otya-service-token"),
            body: await request.clone().json(),
          });
          if (options.phoneError) throw options.phoneError;
          return options.phoneResponse ?? Response.json({ ok: true, status: "accepted" }, { status: 202 });
        }
        calls.identity.push({
          url: request.url,
          method: request.method,
          hasAuthorization: Boolean(request.headers.get("authorization")),
        });
        if (options.identityError) throw options.identityError;
        return Response.json(options.identityResponse ?? {
          ok: true,
          user_id: userId,
          email: "attendant@example.invalid",
          email_verified: true,
        }, { status: options.identityStatus ?? 200 });
      },
    },
    OPOINT_PHONE_SERVICE_TOKEN: options.phoneServiceToken ?? "synthetic-opoint-phone-service-token-32-bytes",
    PHONE_VERIFICATION_ENABLED: options.phoneVerificationEnabled ?? "true",
    DB: {
      prepare(sql) {
        const statement = {
          sql,
          values: [],
          bind(...values) {
            this.values = values;
            return this;
          },
          async first() {
            calls.queries.push({ method: "first", sql: this.sql, values: this.values });
            if (this.sql.includes("FROM staff_memberships sm JOIN companies c")) {
              const [subject, companyId] = this.values;
              return subject === userId
                && membership
                && companyId === membership.company_id
                && membership.status === "ACTIVE"
                ? membership
                : null;
            }
            if (this.sql.includes("FROM staff_work_assignments a JOIN branches b")) {
              const [companyId, membershipId, branchId, workArea] = this.values;
              return assignment
                && assignment.company_id === companyId
                && assignment.staff_membership_id === membershipId
                && assignment.branch_id === branchId
                && assignment.work_area === workArea
                && assignment.status === "ACTIVE"
                ? assignment
                : null;
            }
            if (this.sql.includes("FROM branches WHERE company_id")) {
              const [companyId, branchId] = this.values;
              return companyId === activeMembership.company_id && branchId === "branch-main"
                ? { id: "branch-main" }
                : null;
            }
            throw new Error("Unexpected first() query in security boundary test");
          },
          async all() {
            calls.queries.push({ method: "all", sql: this.sql, values: this.values });
            if (this.sql.includes("FROM products WHERE company_id")) {
              return { results: options.products ?? [{
                id: "product-1",
                sku: "TEST-001",
                name: "Synthetic product",
                cost_amount: 5000,
                selling_amount: 7000,
              }] };
            }
            if (this.sql.includes("FROM customers WHERE company_id")) {
              return { results: options.customers ?? [{
                id: "customer-1",
                customer_ref: "CUS-001",
                display_name: "Synthetic customer",
                phone_e164: "+256700123456",
                email: "private.customer@example.invalid",
                tax_identifier: "TIN-SYNTHETIC-1",
                status: "ACTIVE",
              }] };
            }
            throw new Error("Unexpected all() query in security boundary test");
          },
          async run() {
            throw new Error("Unexpected D1 write in read-only security boundary test");
          },
        };
        return statement;
      },
      async batch() {
        throw new Error("Unexpected D1 batch in read-only security boundary test");
      },
    },
  };

  return { env, calls };
}

function productRequest({ token = "synthetic-access-token", companyId = "company-otya", branchId } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (companyId) headers["x-company-id"] = companyId;
  if (branchId) headers["x-branch-id"] = branchId;
  return new Request("https://opoint.test/v1/products", { method: "GET", headers });
}

test("rejects missing bearer token before contacting OID or D1", async () => {
  const { env, calls } = makeEnv();
  const response = await worker.fetch(productRequest({ token: "" }), env);

  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "unauthorized" });
  assert.equal(calls.identity.length, 0);
  assert.equal(calls.queries.length, 0);
});

test("rejects an unverified OID identity before querying company data", async () => {
  const { env, calls } = makeEnv({
    identityResponse: { ok: false, user_id: "user-otya-a" },
  });
  const response = await worker.fetch(productRequest(), env);

  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "unauthorized" });
  assert.equal(calls.identity.length, 1);
  assert.equal(calls.identity[0].url, "https://oid/auth/verify");
  assert.equal(calls.identity[0].method, "GET");
  assert.equal(calls.identity[0].hasAuthorization, true);
  assert.equal(calls.queries.length, 0);
});

test("fails closed when the OID service binding is unavailable", async () => {
  const { env, calls } = makeEnv({ identityError: new Error("synthetic OID outage") });
  const response = await worker.fetch(productRequest(), env);

  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "identity_service_unavailable" });
  assert.equal(calls.queries.length, 0);
});

test("OID rate limits and server failures return retryable service-unavailable, not unauthorized", async () => {
  for (const status of [408, 425, 429, 500, 502, 503, 504]) {
    const { env, calls } = makeEnv({ identityStatus: status });
    const response = await worker.fetch(productRequest(), env);
    assert.equal(response.status, 503, `OID status ${status}`);
    assert.deepEqual(await response.json(), { error: "identity_service_unavailable" });
    assert.equal(calls.queries.length, 0, `D1 must not be queried after OID status ${status}`);
  }
});

test("OID rejection statuses remain unauthorized rather than transient", async () => {
  for (const status of [401, 403]) {
    const { env, calls } = makeEnv({ identityStatus: status });
    const response = await worker.fetch(productRequest(), env);
    assert.equal(response.status, 401, `OID status ${status}`);
    assert.deepEqual(await response.json(), { error: "unauthorized" });
    assert.equal(calls.queries.length, 0);
  }
});

test("denies a verified person who is not a member of the selected company", async () => {
  const { env, calls } = makeEnv();
  const response = await worker.fetch(productRequest({ companyId: "another-company" }), env);

  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "company_access_denied");
  assert.equal(calls.queries.length, 1);
  assert.deepEqual(calls.queries[0].values, ["user-otya-a", "another-company"]);
  assert.equal(calls.queries.some(query => query.sql.includes("FROM products")), false);
});

function phoneVerificationRequest(action, body, { token = "synthetic-access-token", companyId = "company-otya" } = {}) {
  return new Request("https://opoint.test/v1/account/phone/" + action, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "x-company-id": companyId,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

test("active Opoint members can request phone verification only through the private OID service boundary", async () => {
  const { env, calls } = makeEnv();
  const response = await worker.fetch(phoneVerificationRequest("request", { phone_number: "+256700123456" }), env);

  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { ok: true, status: "accepted" });
  assert.equal(calls.identity.length, 1);
  assert.equal(calls.phone.length, 1);
  assert.equal(new URL(calls.phone[0].url).pathname, "/internal/opoint/phone/request");
  assert.equal(calls.phone[0].method, "POST");
  assert.equal(calls.phone[0].hasAuthorization, true);
  assert.equal(calls.phone[0].service, "opoint");
  assert.equal(calls.phone[0].serviceToken, "synthetic-opoint-phone-service-token-32-bytes");
  assert.deepEqual(calls.phone[0].body, { phone_number: "+256700123456" });
});

test("Opoint phone verification consumes only the A1234-shaped code through the private OID boundary", async () => {
  const { env, calls } = makeEnv();
  const response = await worker.fetch(phoneVerificationRequest("verify", { otp: "a1234" }), env);

  assert.equal(response.status, 202);
  assert.equal(new URL(calls.phone[0].url).pathname, "/internal/opoint/phone/verify");
  assert.deepEqual(calls.phone[0].body, { otp: "A1234" });
});

test("a person without active Opoint company membership cannot request SMS", async () => {
  const { env, calls } = makeEnv({ membership: null });
  const response = await worker.fetch(phoneVerificationRequest("request", { phone_number: "+256700123456" }), env);

  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "company_access_denied");
  assert.equal(calls.phone.length, 0);
});

test("Opoint phone verification stays disabled until the product rollout flag is enabled", async () => {
  const { env, calls } = makeEnv({ phoneVerificationEnabled: "false" });
  const response = await worker.fetch(phoneVerificationRequest("request", { phone_number: "+256700123456" }), env);

  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "phone_verification_disabled");
  assert.equal(calls.phone.length, 0);
});

test("Opoint phone verification fails closed without its dedicated service secret", async () => {
  const { env, calls } = makeEnv({ phoneServiceToken: "" });
  const response = await worker.fetch(phoneVerificationRequest("request", { phone_number: "+256700123456" }), env);

  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "phone_verification_unavailable");
  assert.equal(calls.phone.length, 0);
});

test("denies a member selecting a branch outside their membership scope", async () => {
  const { env, calls } = makeEnv();
  const response = await worker.fetch(productRequest({ branchId: "branch-other" }), env);

  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "branch_access_denied");
  assert.equal(calls.queries.some(query => query.sql.includes("FROM products")), false);
});

test("denies a member without an active work-area assignment", async () => {
  const { env, calls } = makeEnv({ assignment: null });
  const response = await worker.fetch(productRequest(), env);

  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "work_area_assignment_required");
  assert.equal(calls.queries.some(query => query.sql.includes("FROM products")), false);
});

test("returns only company-scoped products and redacts cost from an attendant", async () => {
  const { env, calls } = makeEnv();
  const response = await worker.fetch(productRequest(), env);

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.data.length, 1);
  assert.equal(body.data[0].id, "product-1");
  assert.equal(body.data[0].cost_amount, null);
  const productQuery = calls.queries.find(query => query.sql.includes("FROM products WHERE company_id"));
  assert.ok(productQuery, "expected the company-scoped product query");
  assert.deepEqual(productQuery.values, ["company-otya", "%%"]);
  assert.equal(calls.queries.some(query => query.sql.includes("INSERT ") || query.sql.includes("UPDATE ")), false);
});

test("masks customer contact and tax identifiers for an attendant", async () => {
  const { env } = makeEnv();
  const request = new Request("https://opoint.test/v1/customers", {
    method: "GET",
    headers: {
      authorization: "Bearer synthetic-access-token",
      "x-company-id": "company-otya",
    },
  });
  const response = await worker.fetch(request, env);

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.data[0].phone, "••••••3456");
  assert.equal(body.data[0].email, "p***@example.invalid");
  assert.equal(body.data[0].taxIdentifier, null);
  assert.equal("phone_e164" in body.data[0], false);
  assert.equal("tax_identifier" in body.data[0], false);
});

test("staging identity binding matches the Opoint Worker's OID binding contract", () => {
  const source = readFileSync(new URL("../src/index.mjs", import.meta.url), "utf8");
  const staging = readFileSync(new URL("../../wrangler.opoint-staging.toml", import.meta.url), "utf8");

  assert.match(source, /env\.OID\?\.fetch/);
  assert.match(staging, /binding\s*=\s*"OID"/);
  assert.match(staging, /service\s*=\s*"oid-staging"/);
  assert.match(staging, /PAYMENT_EXECUTION_ENABLED\s*=\s*"false"/);
  assert.match(staging, /PROVIDER_EXECUTION_ENABLED\s*=\s*"false"/);
  assert.match(staging, /AI_ENABLED\s*=\s*"false"/);
});

test("ambiguous company or branch scope selectors are rejected before database access", async () => {
  const cases = [
    ["?companyId=other-company", {"x-company-id":"company-otya"}],
    ["?companyId=company-otya&companyId=other", {}],
    ["?branchId=branch-main&branchId=branch-other", {"x-company-id":"company-otya"}],
    ["?branchId=branch-other", {"x-company-id":"company-otya","x-branch-id":"branch-main"}],
    ["", {"x-company-id":"x".repeat(81)}],
    ["?branchId=branch%20main", {"x-company-id":"company-otya"}],
  ];
  for (const [query,headers] of cases) {
    const {env,calls}=makeEnv();
    const response=await worker.fetch(new Request("https://opoint.test/v1/products"+query,
      {headers:{authorization:"Bearer synthetic-access-token",...headers}}),env);
    assert.equal(response.status,400,query);
    assert.equal(calls.queries.length,0);
  }
});

test("matching company and branch scope selectors still work", async () => {
  const {env}=makeEnv();
  const response=await worker.fetch(new Request("https://opoint.test/v1/products?companyId=company-otya&branchId=branch-main",
    {headers:{authorization:"Bearer synthetic-access-token","x-company-id":"company-otya","x-branch-id":"branch-main"}}),env);
  assert.equal(response.status,200);
});

test("ambiguous bearer headers are rejected before identity verification", async () => {
  for (const authorization of ["Bearer","Bearer first, Bearer second","Bearer first second"]) {
    const {env,calls}=makeEnv();
    const response=await worker.fetch(new Request("https://opoint.test/v1/products",{headers:{authorization}}),env);
    assert.equal(response.status,401);
    assert.equal(calls.identity.length,0);
    assert.equal(calls.queries.length,0);
  }
});

test("oversized or invalid identity response cannot access company records", async () => {
  for(const [identityResponse,status] of [
    [{ok:true,user_id:"user-otya-a",extra:"x".repeat(20000)},503],
    [{ok:true,user_id:"x".repeat(257)},401],
    [{ok:true,user_id:"user-otya-a "},401],
  ]){
    const {env,calls}=makeEnv({identityResponse});
    const response=await worker.fetch(productRequest(),env);
    assert.equal(response.status,status);
    assert.equal(calls.queries.length,0);
  }
});
