import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const workflow = readFileSync(new URL("../.github/workflows/backup-d1.yml", import.meta.url), "utf8")

test("production D1 export receives the dedicated Cloudflare token through Wrangler's expected variable", () => {
  const exportStep = workflow.slice(workflow.indexOf("      - name: Export a consistent D1 SQL snapshot"), workflow.indexOf("      - name: Upload the snapshot to private R2"))
  assert.match(exportStep, /CLOUDFLARE_ACCOUNT_ID:\s*\$\{\{ vars\.CLOUDFLARE_ACCOUNT_ID \}\}/)
  assert.match(exportStep, /CLOUDFLARE_API_TOKEN:\s*\$\{\{ secrets\.OTYAPOINT_BACKUP_CLOUDFLARE_API_TOKEN \}\}/)
  assert.doesNotMatch(exportStep, /OTYAPOINT_BACKUP_CLOUDFLARE_API_TOKEN:\s*\$\{\{/)
  assert.match(exportStep, /node scripts\/export-d1-backup\.mjs/)
})

test("backup stays restricted to canonical Opoint D1 and private R2 checksum verification", () => {
  assert.match(workflow, /refs\/heads\/main/)
  assert.match(workflow, /sha256sum/)
  assert.match(workflow, /aws --endpoint-url/)
  assert.match(workflow, /EXPECTED_SHA256/)
  assert.match(workflow, /EXPECTED_BYTES/)
  assert.match(workflow, /workflow_dispatch:/)
  assert.doesNotMatch(workflow, /^\s+schedule:/m)
})

test("standalone and deployment backups use scoped S3 auth and fail closed on read-back mismatch", () => {
  const production = readFileSync(new URL("../.github/workflows/deploy-api.yml", import.meta.url), "utf8")
  for (const source of [workflow, production]) {
    const step = source.slice(source.indexOf("      - name: Upload the snapshot to private R2"), source.indexOf("      - name:", source.indexOf("      - name: Upload the snapshot to private R2") + 1))
    assert.match(step, /set -euo pipefail/)
    assert.match(step, /accounts\/.*\/tokens\/verify/)
    assert.match(step, /body\?\.result\?\.status !== 'active'/)
    assert.match(step, /AWS_SECRET_ACCESS_KEY=.*sha256sum/)
    assert.match(step, /::add-mask::\$AWS_SECRET_ACCESS_KEY/)
    assert.match(step, /OBJECT_PATH="otyapoint-backups\/\$BACKUP_OBJECT_KEY"/)
    assert.match(step, /aws --endpoint-url "\$R2_ENDPOINT" s3 cp "\$BACKUP_FILE" "s3:\/\/\$OBJECT_PATH"/)
    assert.match(step, /aws --endpoint-url "\$R2_ENDPOINT" s3 cp "s3:\/\/\$OBJECT_PATH" "\$VERIFY_FILE"/)
    assert.match(step, /test "\$ACTUAL_SHA256" = "\$EXPECTED_SHA256" \|\|/)
    assert.match(step, /test "\$ACTUAL_BYTES" = "\$EXPECTED_BYTES" \|\|/)
    assert.doesNotMatch(step, /--acl\s+public-read|r2 object put|upload-artifact/)
    assert.ok(step.indexOf("::add-mask::") < step.indexOf("aws --endpoint-url"))
    assert.ok(step.indexOf('s3 cp "s3://$OBJECT_PATH"') < step.indexOf('test "$ACTUAL_SHA256"'))
    assert.ok(step.indexOf('test "$ACTUAL_BYTES"') < step.indexOf("Verified private R2 backup"))
  }
})

test("backup and production deployments share the same concurrency group and perform preflight before exporting", () => {
  const production = readFileSync(new URL("../.github/workflows/deploy-api.yml", import.meta.url), "utf8")
  for (const source of [workflow, production]) {
    assert.match(source, /group: opoint-production/)
    assert.match(source, /cancel-in-progress: false/)
    assert.ok(source.indexOf("tokens/verify") < source.indexOf("run: node scripts/export-d1-backup.mjs"))
    assert.ok(source.indexOf("aws --version") < source.indexOf("run: node scripts/export-d1-backup.mjs"))
    assert.ok(source.indexOf("SQL export changed before R2 upload (checksum mismatch)") < source.indexOf('s3 cp "$BACKUP_FILE"'))
    assert.match(source, /umask 077/)
  }
  assert.match(workflow, /if: github.ref == 'refs\/heads\/main' && github.event_name == 'workflow_dispatch'/)
})

test("staging diagnostics require a dedicated token without a production fallback", () => {
  for (const path of ["deploy-opoint-staging.yml", "deploy-opoint-dashboard-staging.yml"]) {
    const staging = readFileSync(new URL("../.github/workflows/" + path, import.meta.url), "utf8")
    const dashboard = path === "deploy-opoint-dashboard-staging.yml"
    const secretName = dashboard ? "CLOUDFLARE_API_TOKEN_STAGING_DASHBOARD" : "CLOUDFLARE_API_TOKEN_STAGING"
    assert.ok(staging.includes("Configure the dedicated " + secretName + " secret"))
    if (dashboard) {
      assert.doesNotMatch(staging, /secrets\.CLOUDFLARE_API_TOKEN_STAGING\s/)
      assert.doesNotMatch(staging, /d1 migrations/)
    }
    assert.doesNotMatch(staging, /secrets\.CLOUDFLARE_API_TOKEN\s/);
    const preflight = staging.indexOf("      - name: Verify dedicated staging account token before deployment")
    assert.ok(preflight >= 0)
    const preflightStep = staging.slice(preflight, staging.indexOf("      - name:", preflight + 1))
    assert.ok(preflightStep.includes("CLOUDFLARE_API_TOKEN_STAGING: ${{ secrets." + secretName + " }}"))
    assert.match(preflightStep, /run: node scripts\/verify-staging-token\.mjs/)
    assert.match(staging, /persist-credentials: false/)
    assert.ok(preflight < staging.indexOf(path === "deploy-opoint-staging.yml" ? "Dry-run the authoritative Opoint staging Worker" : "Require private OID and Atlas API Workers"))

  }
})


test("optional recovery rehearsal uses only the verified local read-back, without cloud credentials", () => {
  assert.match(workflow, /rehearse_restore:\s*\n\s*description:.*\n\s*type: boolean\n\s*default: false/)
  const step = workflow.slice(workflow.indexOf("      - name: Rehearse verified snapshot locally"), workflow.indexOf("      - name: Remove temporary SQL files"))
  assert.match(step, /if: inputs\.rehearse_restore == true/)
  assert.match(step, /otyapoint-d1-verify-\$GITHUB_RUN_ID-\$GITHUB_RUN_ATTEMPT\.sql/)
  assert.match(step, /python3 scripts\/verify_backup_restore\.py/)
  assert.match(step, /--expect-table journal_entries --expect-table journal_lines/)
  assert.doesNotMatch(step, /secrets\.|wrangler|aws --endpoint-url|--remote|upload-artifact/)
  assert.ok(workflow.indexOf("Verified private R2 backup") < workflow.indexOf("      - name: Rehearse verified snapshot locally"))
  assert.ok(workflow.indexOf("      - name: Rehearse verified snapshot locally") < workflow.indexOf("      - name: Remove temporary SQL files"))
})
