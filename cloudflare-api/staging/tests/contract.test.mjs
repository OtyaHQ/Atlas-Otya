import test from "node:test";
import assert from "node:assert/strict";
import { normalizeCompanyName, normalizeSlug, isUGXAmount, maskPhone, maskEmail } from "../src/index.mjs";

test("normalizes company names and slugs", () => {
  assert.equal(normalizeCompanyName("  Otya Holdings   Limited "), "Otya Holdings Limited");
  assert.equal(normalizeSlug("Mbirizi Shop & Electronics"), "mbirizi-shop-electronics");
});

test("accepts only safe non-negative integer UGX amounts", () => {
  assert.equal(isUGXAmount(0), true);
  assert.equal(isUGXAmount(125000), true);
  assert.equal(isUGXAmount(-1), false);
  assert.equal(isUGXAmount(1.5), false);
  assert.equal(isUGXAmount(Number.MAX_SAFE_INTEGER + 1), false);
});

test("masks phone and email values", () => {
  assert.equal(maskPhone("+256772123456"), "••••••3456");
  assert.equal(maskPhone("123"), "****");
  assert.equal(maskEmail("peter@example.com"), "p***@example.com");
  assert.equal(maskEmail("not-an-email"), null);
});

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

test("staging identity service never binds to production Auth", () => {
  const config = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../wrangler.opoint-staging.toml"), "utf8");
  assert.match(config, /binding\s*=\s*"OID"[\s\S]*?service\s*=\s*"oid-staging"/);
  assert.doesNotMatch(config, /service\s*=\s*"otya-auth"/);
  assert.match(config, /ENVIRONMENT\s*=\s*"staging"/);
  assert.equal(existsSync(new URL("../wrangler.toml", import.meta.url)), false, "historical prototype must not have a deployable manifest");
});

test("OtyaPoint staging deployment is manual and waits for isolated Otya ID", () => {
  const manifest = readFileSync(new URL("../../../wrangler.opoint-staging.toml", import.meta.url), "utf8");
  const workflow = readFileSync(new URL("../../../.github/workflows/deploy-opoint-staging.yml", import.meta.url), "utf8");
  assert.match(manifest, /name = "atlas-api-staging"/);
  assert.match(manifest, /workers_dev = false/);
  assert.match(manifest, /ENVIRONMENT = "staging"/);
  assert.ok(manifest.includes('binding = "OID"\nservice = "oid-staging"'));
  assert.doesNotMatch(manifest, /service = "otya-auth"/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /DEPLOY-STAGING/);
  assert.match(workflow, /CLOUDFLARE_API_TOKEN_STAGING/);
  assert.ok(workflow.includes("/workers/scripts/oid-staging/settings"));
  assert.ok(workflow.includes("wrangler@4.173.1 deploy --config wrangler.opoint-staging.toml"));
  assert.ok(workflow.includes("binding.service !== \'oid-staging\'"));
});
