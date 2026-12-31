import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync, mkdtempSync, writeFileSync, chmodSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"

const storage = readFileSync(new URL("./verify-backup-r2.sh", import.meta.url), "utf8")
const workflow = readFileSync(new URL("../.github/workflows/backup-d1.yml", import.meta.url), "utf8")

test("production D1 export receives the dedicated Cloudflare token through Wrangler's expected variable", () => {
  const exportStep = workflow.slice(workflow.indexOf("      - name: Export a consistent D1 SQL snapshot"), workflow.indexOf("      - name: Upload the snapshot to private R2"))
  assert.match(exportStep, /CLOUDFLARE_ACCOUNT_ID:\s*\$\{\{ vars\.CLOUDFLARE_ACCOUNT_ID \}\}/)
  assert.match(exportStep, /CLOUDFLARE_API_TOKEN:\s*\$\{\{ secrets\.ATLAS_PRODUCTION_D1_BACKUP_TOKEN \}\}/)
  assert.doesNotMatch(exportStep, /ATLAS_PRODUCTION_D1_BACKUP_TOKEN:\s*\$\{\{/)
  assert.match(exportStep, /node scripts\/export-d1-backup\.mjs/)
})

test("backup stays restricted to canonical Opoint D1 and private R2 checksum verification", () => {
  assert.match(workflow, /refs\/heads\/main/)
  assert.match(storage, /sha256sum/)
  assert.match(storage, /aws --endpoint-url/)
  assert.match(workflow, /EXPECTED_SHA256/)
  assert.match(workflow, /EXPECTED_BYTES/)
  assert.match(workflow, /workflow_dispatch:/)
  assert.match(workflow, /schedule:\s*\n\s*#.*\n\s*- cron: '17 23 \* \* \*'/)
  assert.match(workflow, /github\.ref == 'refs\/heads\/main' && \(github\.event_name == 'workflow_dispatch' \|\| github\.event_name == 'schedule'\)/)
  assert.match(workflow, /environment: production/)
  assert.doesNotMatch(workflow, /pull_request|upload-artifact|d1 migrations|wrangler.*deploy|continue-on-error/)
})

test("standalone and deployment backups share the same dedicated R2 verification boundary", () => {
  const production = readFileSync(new URL("../.github/workflows/deploy-api.yml", import.meta.url), "utf8")
  for (const source of [workflow, production]) {
    const step = source.slice(source.indexOf("      - name: Upload the snapshot to private R2"), source.indexOf("      - name:", source.indexOf("      - name: Upload the snapshot to private R2") + 1))
    assert.ok(step.includes("AWS_ACCESS_KEY_ID: ${{ secrets.OTYAPOINT_BACKUP_R2_ACCESS_KEY_ID }}"))
    assert.ok(step.includes("AWS_SECRET_ACCESS_KEY: ${{ secrets.OTYAPOINT_BACKUP_R2_SECRET_ACCESS_KEY }}"))
    assert.ok(step.includes("run: bash scripts/verify-backup-r2.sh verify"))
    assert.doesNotMatch(step, /CLOUDFLARE_API_TOKEN|upload-artifact/)
    assert.match(source, /group: opoint-production/)
    assert.match(source, /cancel-in-progress: false/)
    const exported = source.indexOf("run: node scripts/export-d1-backup.mjs")
    const credentialPreflight = source === workflow ? "node scripts/verify-backup-token.mjs" : "tokens/verify"
    assert.ok(source.indexOf(credentialPreflight) >= 0 && source.indexOf(credentialPreflight) < exported)
    assert.ok(source.indexOf("aws --version") < exported)
    assert.ok(source.indexOf("run: bash scripts/verify-backup-r2.sh preflight") < exported)
  }
  assert.ok(storage.includes("set -euo pipefail"))
  assert.ok(storage.includes("umask 077"))
  assert.ok(storage.includes("BUCKET=otyapoint-backups"))
  assert.ok(storage.includes('test "$ACTUAL_SHA256" = "$EXPECTED_SHA256"'))
  assert.ok(storage.includes('test "$ACTUAL_BYTES" = "$EXPECTED_BYTES"'))
  assert.ok(storage.indexOf("SQL export changed before R2 upload (checksum mismatch)") < storage.indexOf('s3 cp "$BACKUP_FILE"'))
  assert.doesNotMatch(storage, /--acl\s+public-read|r2 object put|upload-artifact|CLOUDFLARE_API_TOKEN/)
  assert.ok(storage.indexOf('test "$ACTUAL_BYTES"') < storage.indexOf("Verified private R2 backup"))
})

test("shared R2 script verifies a synthetic read-back and stops on unusable credentials, checksum drift or wrong object key", () => {
  const dir = mkdtempSync(join(tmpdir(), "atlas-r2-test-"))
  try {
    const fixture = "CREATE TABLE test(id INTEGER);\n";
    const backup = join(dir, "snapshot.sql");
    const remote = join(dir, "remote.sql");
    const fake = join(dir, "aws");
    writeFileSync(backup, fixture);
    writeFileSync(fake, `#!/usr/bin/env bash
set -eu
case "$3 $4" in
  "s3api list-objects-v2") exit 0;;
  "s3 cp") if [[ "$5" == s3://* ]]; then cp "$FAKE_REMOTE" "$6"; if [[ "\${TEST_CORRUPT:-}" == yes ]]; then printf bad >> "$6"; fi; else cp "$5" "$FAKE_REMOTE"; fi;;
  *) exit 4;;
esac
`);
    chmodSync(fake, 0o700);
    const env={...process.env,PATH:dir+":"+process.env.PATH,CLOUDFLARE_ACCOUNT_ID:"a".repeat(32),AWS_ACCESS_KEY_ID:"b".repeat(32),AWS_SECRET_ACCESS_KEY:"c".repeat(64),GITHUB_RUN_ID:"123",GITHUB_RUN_ATTEMPT:"1",BACKUP_OBJECT_KEY:"d1/opoint-prod-db/2026-12-31/backup-123-1.sql",EXPECTED_SHA256:createHash("sha256").update(fixture).digest("hex"),EXPECTED_BYTES:String(Buffer.byteLength(fixture)),RUNNER_TEMP:dir,BACKUP_FILE:backup,FAKE_REMOTE:remote};
    const run=(mode,patch={})=>spawnSync("bash",[new URL("./verify-backup-r2.sh",import.meta.url).pathname,mode],{encoding:"utf8",env:{...env,...patch}});
    assert.equal(run("preflight").status,0);
    assert.equal(run("preflight",{AWS_SECRET_ACCESS_KEY:""}).status,1);
    const good=run("verify");
    assert.equal(good.status,0,good.stderr);
    assert.match(good.stdout,/Verified private R2 backup/);
    assert.equal(run("verify",{TEST_CORRUPT:"yes"}).status,1);
    assert.equal(run("verify",{EXPECTED_SHA256:"d".repeat(64)}).status,1);
    assert.equal(run("verify",{BACKUP_OBJECT_KEY:"other/path.sql"}).status,1);
  } finally {rmSync(dir,{recursive:true,force:true});}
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


test("scheduled and optional manual recovery rehearsals use only the verified local read-back, without cloud credentials", () => {
  assert.match(workflow, /rehearse_restore:\s*\n\s*description:.*\n\s*type: boolean\n\s*default: false/)
  const step = workflow.slice(workflow.indexOf("      - name: Rehearse verified snapshot locally"), workflow.indexOf("      - name: Remove temporary SQL files"))
  assert.match(step, /if: github\.event_name == 'schedule' \|\| inputs\.rehearse_restore == true/)
  assert.match(step, /--expect-table customer_receipt_owners --expect-table cash_session_control_events/)
  assert.match(step, /otyapoint-d1-verify-\$GITHUB_RUN_ID-\$GITHUB_RUN_ATTEMPT\.sql/)
  assert.match(step, /python3 scripts\/verify_backup_restore\.py/)
  assert.match(step, /--expect-table journal_entries --expect-table journal_lines/)
  assert.doesNotMatch(step, /secrets\.|wrangler|aws --endpoint-url|--remote|upload-artifact/)
  assert.ok(workflow.indexOf("run: bash scripts/verify-backup-r2.sh verify") < workflow.indexOf("      - name: Rehearse verified snapshot locally"))
  assert.ok(workflow.indexOf("      - name: Rehearse verified snapshot locally") < workflow.indexOf("      - name: Remove temporary SQL files"))
})

test("production deployment mandates an isolated restore of the actual R2 read-back before migration", () => {
  const prod = readFileSync(new URL("../.github/workflows/deploy-api.yml", import.meta.url), "utf8")
  const verify = prod.indexOf("run: bash scripts/verify-backup-r2.sh verify")
  const start = prod.indexOf("      - name: Require successful restore rehearsal before schema changes")
  const migrate = prod.indexOf("      - name: Apply only checksum-verified Opoint production migrations")
  assert.ok(verify >= 0 && verify < start && start < migrate)
  const step = prod.slice(start, migrate)
  assert.match(step, /python3 scripts\/verify_backup_restore\.py/)
  assert.match(step, /otyapoint-d1-verify-\$GITHUB_RUN_ID-\$GITHUB_RUN_ATTEMPT\.sql/)
  assert.match(step, /--sha256 "\$EXPECTED_SHA256"/)
  assert.match(step, /--expect-table journal_entries --expect-table journal_lines/)
  assert.doesNotMatch(step, /\bif:|continue-on-error|secrets\.|--remote|upload-artifact/)
  assert.ok(prod.indexOf("      - name: Deploy the private production Worker") > migrate)
})


test("backup workflow reports failed recovery and cleans runner SQL without publishing backup artifacts", () => {
  const cleanup = workflow.slice(workflow.indexOf("      - name: Remove temporary SQL files"), workflow.indexOf("      - name: Report backup and recovery result"))
  assert.match(cleanup, /if: always\(\)/)
  assert.match(cleanup, /rm -f/)
  assert.match(cleanup, /otyapoint-d1-verify-/)
  const summary = workflow.slice(workflow.indexOf("      - name: Report backup and recovery result"))
  assert.match(summary, /if: always\(\)/)
  assert.match(summary, /job.status/)
  assert.match(summary, /::error::Atlas backup or recovery did not complete/)
  assert.match(summary, /GITHUB_STEP_SUMMARY/)
  assert.doesNotMatch(summary, /secrets\.|upload-artifact|BACKUP_FILE|EXPECTED_SHA256/)
})
