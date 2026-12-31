import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const workflow = readFileSync(new URL("../.github/workflows/deploy-atlas-dashboard-production.yml", import.meta.url), "utf8");
const api = readFileSync(new URL("../.github/workflows/deploy-api.yml", import.meta.url), "utf8");
const config = readFileSync(new URL("../cloudflare.config.ts", import.meta.url), "utf8");
test("production dashboard is manually gated on private main release and protected environment", () => {
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /environment: production/);
  assert.match(workflow, /test "\$CONFIRM" = DEPLOY-ATLAS-PRODUCTION/);
  assert.match(workflow, /\.conclusion == "success" and \.head_branch == "main"/);
  for (const step of ["Require successful restore rehearsal before schema changes", "Apply only checksum-verified Opoint production migrations 0012 through 0017", "Deploy the private production Worker after backup and schema verification"]) {
    assert.ok(api.includes(step));
    assert.ok(workflow.includes(step));
  }
});
test("deployment is least privilege, private, pinned and does not provision or migrate", () => {
  assert.match(workflow, /secrets\.ATLAS_PRODUCTION_DASHBOARD_TOKEN/);
  assert.doesNotMatch(workflow, /secrets\.(?:CLOUDFLARE_API_TOKEN|ATLAS_PRODUCTION_D1_BACKUP_TOKEN)\s*\}\}/);
  assert.match(workflow, /private_worker oid "\$OID_VERSION"/);
  assert.match(workflow, /private_worker opoint "\$API_VERSION"/);
  assert.match(workflow, /private_worker atlas-dashboard "\$DASHBOARD_VERSION"/);
  assert.match(workflow, /\.result\.enabled == false and \.result\.previews_enabled == false/);
  assert.match(workflow, /\.result\.deployments\[0\]\.versions \| length == 1/);
  assert.match(workflow, /source" == api[\s\S]*?\.result\.bindings \| length == 0[\s\S]*?--no-provision --force/);
  assert.equal((workflow.match(/--force/g) || []).length, 1);
  for (const line of workflow.split("\n").filter(l => l.includes("cf deploy"))) assert.match(line, /--prebuilt --mode atlas-production --no-provision/);
  assert.doesNotMatch(workflow, /wrangler d1|d1 execute|workers\/domains/);
  assert.match(config, /name: "atlas-dashboard"/);
  assert.match(config, /workersDev: false/);
  assert.match(config, /previewUrls: false/);
});
