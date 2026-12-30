import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dashboardTarget } from "../../config/dashboard-targets.mjs";

const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const prod = read("wrangler.toml");
const staging = read("wrangler.opoint-staging.toml");
const config = read("cloudflare.config.ts");
const stageDeploy = read(".github/workflows/deploy-opoint-dashboard-staging.yml");
const rehearsal = read(".github/workflows/atlas-dashboard-parity.yml");
const stringValue = (text, key) => {
  const values = [...text.matchAll(new RegExp('^' + key + '\\s*=\\s*"([^"]+)"\\s*$', 'gm'))];
  assert.equal(values.length, 1, key);
  return values[0][1];
};

test("one dashboard codebase, two explicit immutable targets and fail-closed invalid inputs", () => {
  assert.deepEqual(dashboardTarget(), dashboardTarget("staging"));
  assert.deepEqual(dashboardTarget("staging"), {name:"atlas-dashboard-staging", identity:"oid-staging", api:"atlas-api-staging"});
  assert.deepEqual(dashboardTarget("production"), {name:"atlas-dashboard", identity:"oid", api:"opoint"});
  for (const value of ["", "prod", "STAGING", "preview", "__proto__", "constructor", null]) {
    assert.throws(() => dashboardTarget(value), /Unknown Atlas dashboard target/);
  }
  assert.ok(Object.isFrozen(dashboardTarget("production")));
  assert.match(config, /dashboardTarget\(process\.env\.ATLAS_DASHBOARD_TARGET\)/);
  assert.match(config, /entrypoint: "vinext\/server\/fetch-handler"/);
  assert.match(config, /workersDev: false/);
  assert.match(config, /previewUrls: false/);
  assert.doesNotMatch(config, /domains:|routes:|bindings\.d1/);
});

test("both APIs use the same product, schema, canonical implementation, and disabled execution gates", () => {
  for (const gate of ["PAYMENT_EXECUTION_ENABLED", "PROVIDER_EXECUTION_ENABLED", "AI_ENABLED", "PHONE_VERIFICATION_ENABLED", "ACCOUNT_EVENT_EMAIL_ENABLED"]) {
    assert.equal(stringValue(prod, gate), "false");
    assert.equal(stringValue(staging, gate), "false");
  }
  assert.equal(stringValue(prod, "PRODUCT_CODE"), stringValue(staging, "PRODUCT_CODE"));
  assert.equal(stringValue(prod, "migrations_dir"), stringValue(staging, "migrations_dir"));
  assert.equal(stringValue(prod, "main"), "backend/src/index.mjs");
  assert.match(read("backend/src/staging-entrypoint.mjs"), /import worker from "\.\/index\.mjs"/);
});

test("API database IDs, identity binding targets, names and environments never overlap", () => {
  assert.notEqual(stringValue(prod, "database_id"), stringValue(staging, "database_id"));
  assert.notEqual(stringValue(prod, "database_name"), stringValue(staging, "database_name"));
  for (const [name, manifest] of [["production",prod],["staging",staging]]) {
    assert.equal(stringValue(manifest, "ENVIRONMENT"), name);
    assert.equal(stringValue(manifest, "name"), dashboardTarget(name).api);
    assert.equal(stringValue(manifest, "service"), dashboardTarget(name).identity);
    assert.match(manifest, /^workers_dev = false$/m);
    assert.match(manifest, /^preview_urls = false$/m);
  }
});

test("staging workflow pins its target; parity workflow builds without deployment or secrets", () => {
  assert.match(stageDeploy, /ATLAS_DASHBOARD_TARGET: staging/);
  assert.match(rehearsal, /target: \[staging, production\]/);
  assert.match(rehearsal, /ATLAS_DASHBOARD_TARGET: \$\{\{ matrix\.target \}\}/);
  assert.match(rehearsal, /npm run build:vinext/);
  assert.doesNotMatch(rehearsal, /secrets\.|wrangler deploy|cf deploy|cloudflare deploy|migrations apply/);
});
