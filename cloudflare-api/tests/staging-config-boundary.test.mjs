import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dashboardTarget } from "../../config/dashboard-targets.mjs";

const manifest = readFileSync(new URL("../../wrangler.opoint-staging.toml", import.meta.url), "utf8");
const worker = readFileSync(new URL("../../backend/src/index.mjs", import.meta.url), "utf8");
const cloudflare = readFileSync(new URL("../../cloudflare.config.ts", import.meta.url), "utf8");
const apiDeploy = readFileSync(new URL("../../.github/workflows/deploy-opoint-staging.yml", import.meta.url), "utf8");
const dashboardPackage = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
const dashboardDeploy = readFileSync(new URL("../../.github/workflows/deploy-opoint-dashboard-staging.yml", import.meta.url), "utf8");

test("Atlas staging API is private and can only be reached through service bindings", () => {
  assert.match(manifest, /^workers_dev\s*=\s*false\s*$/m);
  assert.match(manifest, /^preview_urls\s*=\s*false\s*$/m);
  assert.match(manifest, /\[\[services\]\]\s*\n\s*binding\s*=\s*"OID"\s*\n\s*service\s*=\s*"oid-staging"/);
  assert.doesNotMatch(manifest, /custom_domain\s*=\s*true|\bworkers_dev\s*=\s*true/);
  assert.match(worker, /env\.OID/);
  assert.doesNotMatch(worker, /env\.AUTH\b/);
});

test("Atlas dashboard Worker has no public workers.dev or version preview URL", () => {
  assert.equal(dashboardTarget("staging").name, "atlas-dashboard-staging");
  assert.match(cloudflare, /name:\s*target\.name/);
  assert.match(cloudflare, /workersDev:\s*false/);
  assert.match(cloudflare, /previewUrls:\s*false/);
  assert.equal(dashboardTarget("staging").identity, "oid-staging");
  assert.match(cloudflare, /worker:\s*target\.identity/);
  assert.equal(dashboardTarget("staging").api, "atlas-api-staging");
  assert.match(cloudflare, /worker:\s*target\.api/);
  assert.doesNotMatch(cloudflare, /domains:\s*\[/);
});

test("Atlas staging cannot initiate payments, provider calls, or AI", () => {
  for (const feature of ["PAYMENT_EXECUTION_ENABLED", "PROVIDER_EXECUTION_ENABLED", "AI_ENABLED"]) {
    assert.match(manifest, new RegExp("^" + feature + '\\s*=\\s*"false"\\s*$', "m"));
  }
  assert.match(manifest, /^ENVIRONMENT\s*=\s*"staging"\s*$/m);
});

test("API release is gated, applies migrations, verifies private identity bindings, and has no legacy public URL", () => {
  assert.match(apiDeploy, /workflow_dispatch:/);
  assert.match(apiDeploy, /DEPLOY-STAGING/);
  assert.match(apiDeploy, /d1 migrations apply opoint-staging-db --remote/);
  assert.match(apiDeploy, /binding\.service !== 'oid-staging'/);
  assert.match(apiDeploy, /PAYMENT_EXECUTION_ENABLED/);
  assert.match(apiDeploy, /workers.*atlas-api-staging.*subdomain/);
  assert.match(apiDeploy, /previews_enabled == false/);
  assert.doesNotMatch(apiDeploy, /petersmartlink\.workers\.dev|petersmartlink\.com/);
  assert.doesNotMatch(apiDeploy, /Smoke test deployed OtyaPoint staging API/);
});

test("dashboard release is manual, identity-gated, uses Vinext, and remains private", () => {
  assert.match(dashboardDeploy, /workflow_dispatch:/);
  assert.match(dashboardDeploy, /github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'/);
  assert.match(dashboardDeploy, /DEPLOY-STAGING/);
  assert.match(dashboardDeploy, /CLOUDFLARE_API_TOKEN_STAGING/);
  assert.match(dashboardDeploy, /for worker in oid-staging atlas-api-staging; do/);
  assert.match(dashboardDeploy, /workers\/scripts\/\$worker/);
  assert.match(dashboardDeploy, /"\$base\/settings"/);
  assert.doesNotMatch(dashboardDeploy, /"\$base"\s*\|\s*jq/);
  assert.match(dashboardDeploy, /"\$base\/subdomain"/);
  assert.match(dashboardDeploy, /workers\/scripts\/atlas-api-staging\/settings/);
  assert.match(dashboardDeploy, /npx @vinext\/cloudflare deploy --env staging --dry-run/);
  assert.match(dashboardDeploy, /npx @vinext\/cloudflare deploy --env staging/);
  assert.match(dashboardDeploy, /workers\/scripts\/atlas-dashboard-staging\/subdomain/);
  assert.doesNotMatch(dashboardDeploy, /wrangler deploy|petersmartlink/);
});

test("dashboard toolchain produces the v1 build format required by cf RC", () => {
  assert.equal(dashboardPackage.devDependencies.cf, "1.0.0-rc.1");
  assert.equal(dashboardPackage.devDependencies["@cloudflare/vite-plugin"], "2.0.0-rc.0");
  assert.match(dashboardDeploy, /test -d \.cloudflare\/output\/v1/);
});


test("script-API staging replacement is opt-in, version-bound, single-target and cannot provision resources", () => {
  const deploy = dashboardDeploy.slice(dashboardDeploy.indexOf("      - name: Deploy the private staging dashboard Worker"), dashboardDeploy.indexOf("      - name: Verify the dashboard has no public workers.dev or preview hostname"));
  assert.match(dashboardDeploy, /replace_existing_version:\s*\n\s*description:.*\n\s*required: false/);
  assert.match(deploy, /if \[\[ -z "\$REPLACE_VERSION" \]\]; then\s*\n\s*npx @vinext\/cloudflare deploy --env staging\s*\n\s*else/);
  assert.match(deploy, /workers\/scripts\/atlas-dashboard-staging/);
  assert.match(deploy, /\.source == "api" and \(\.versions \| length == 1\) and \.versions\[0\]\.version_id == \$expected and \.versions\[0\]\.percentage == 100/);
  assert.match(deploy, /name:"OTYA_ID",type:"service",service:"oid-staging"/);
  assert.match(deploy, /name:"OPOINT_API",type:"service",service:"atlas-api-staging"/);
  assert.match(deploy, /previous Worker version for rollback/);
  assert.ok(deploy.indexOf("$base/deployments") < deploy.indexOf(" --force"));
  assert.ok(deploy.indexOf("$base/settings") < deploy.indexOf(" --force"));
  assert.ok(deploy.indexOf("$base/subdomain") < deploy.indexOf(" --force"));
  assert.equal((dashboardDeploy.match(/--force/g) || []).length, 1);
  assert.match(deploy, /npx --no-install cf deploy --prebuilt --mode staging --no-provision --force/);
});
