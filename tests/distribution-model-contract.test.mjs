import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const readme = read("README.md");
const architecture = read("docs/ARCHITECTURE.md");
const distribution = read("docs/DISTRIBUTION_MODEL.md");
const adapters = read("docs/architecture/CUSTOMER_DATABASE_ADAPTERS.md");

test("Atlas has one active company-only deployment and preserves runtime boundaries", () => {
  assert.match(readme, /private software for Otya's own operations/);
  assert.match(readme, /no customer-hosted distribution, multi-company signup or standalone customer installation in scope/i);
  assert.match(readme, /staff join by invitation/i);
  assert.match(architecture, /Otya ecosystem profile is the only active deployment target/i);
  assert.match(architecture, /OID supplies verified identity/);
  assert.match(architecture, /owns its D1 business schema/);
  assert.match(architecture, /Preserve all current production and staging resources/);
  assert.match(distribution, /previous proposal to distribute standalone software to unrelated customer companies was superseded/);
  assert.match(distribution, /Do not implement unrelated-company provisioning, alternate public staff identities or a multi-tenant SaaS/);
  assert.match(distribution, /existing Cloudflare deployment and business data remain authoritative until a tested migration/);
  assert.match(distribution, /Keep old and new hosts from independently accepting financial writes/);
});

test("Atlas owns business persistence; Otya Engine local KV is not the business database", () => {
  assert.match(adapters, /Engine storage is not the Opoint database/i);
  assert.match(adapters, /relational business schema/i);
  assert.match(adapters, /PostgreSQL/);
  assert.match(adapters, /existing D1 profile is retained for the Otya-operated ecosystem deployment/i);
});

test("customer database adapter designs remain historical and are not represented as implemented", () => {
  assert.match(adapters, /\*\*Status:\*\* superseded historical design/);
  assert.match(adapters, /no standalone PostgreSQL adapter is implemented/i);
  assert.match(architecture, /No customer-hosted distribution, multi-company onboarding, new database engine or standalone identity provider is in scope/);
});
