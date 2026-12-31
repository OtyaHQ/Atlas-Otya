#!/usr/bin/env bash
# Shared production backup storage boundary. Credentials are independent from D1 export.
# The caller supplies only bucket-scoped R2 S3 credentials; no fallback or derived keys.
set -euo pipefail
umask 077
fail() { printf '%s\n' "::error::$1" >&2; exit 1; }
[[ "${CLOUDFLARE_ACCOUNT_ID:-}" =~ ^[a-f0-9]{32}$ ]] || fail "Invalid Cloudflare account ID."
[[ "${AWS_ACCESS_KEY_ID:-}" =~ ^[a-fA-F0-9]{32}$ ]] || fail "Configure OTYAPOINT_BACKUP_R2_ACCESS_KEY_ID in the production GitHub Environment."
[[ "${AWS_SECRET_ACCESS_KEY:-}" =~ ^[a-fA-F0-9]{64}$ ]] || fail "Configure OTYAPOINT_BACKUP_R2_SECRET_ACCESS_KEY in the production GitHub Environment."
unset AWS_SESSION_TOKEN AWS_SECURITY_TOKEN AWS_PROFILE AWS_DEFAULT_PROFILE AWS_WEB_IDENTITY_TOKEN_FILE AWS_ROLE_ARN
export AWS_DEFAULT_REGION=auto AWS_EC2_METADATA_DISABLED=true
export AWS_CONFIG_FILE=/dev/null AWS_SHARED_CREDENTIALS_FILE=/dev/null
export AWS_REQUEST_CHECKSUM_CALCULATION=WHEN_REQUIRED AWS_RESPONSE_CHECKSUM_VALIDATION=WHEN_REQUIRED
R2_ENDPOINT="https://$CLOUDFLARE_ACCOUNT_ID.r2.cloudflarestorage.com"
BUCKET=otyapoint-backups
case "${1:-}" in
  preflight)
    # Do not print object names, credentials, or backup contents.
    aws --endpoint-url "$R2_ENDPOINT" s3api list-objects-v2 --bucket "$BUCKET" --max-keys 1 --query KeyCount --output text >/dev/null || fail "Restricted R2 backup credential cannot list the private backup bucket."
    echo "Private R2 backup bucket read authorization verified."
    ;;
  verify)
    [[ "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ && "${GITHUB_RUN_ATTEMPT:-}" =~ ^[0-9]+$ ]] || fail "Invalid workflow identity."
    [[ "${BACKUP_OBJECT_KEY:-}" =~ ^d1/opoint-prod-db/[0-9]{4}-[0-9]{2}-[0-9]{2}/backup-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}\.sql$ ]] || fail "Invalid backup object key."
    [[ "${EXPECTED_SHA256:-}" =~ ^[a-f0-9]{64}$ && "${EXPECTED_BYTES:-}" =~ ^[1-9][0-9]*$ ]] || fail "Invalid expected backup checksum or size."
    test -f "${BACKUP_FILE:-}" || fail "Missing source SQL backup."
    test -n "${RUNNER_TEMP:-}" && test -d "$RUNNER_TEMP" || fail "Missing runner temporary directory."
    test "$(sha256sum "$BACKUP_FILE" | cut -d ' ' -f1)" = "$EXPECTED_SHA256" || fail "SQL export changed before R2 upload (checksum mismatch)."
    test "$(wc -c < "$BACKUP_FILE" | tr -d ' ')" = "$EXPECTED_BYTES" || fail "SQL export changed before R2 upload (size mismatch)."
    OBJECT_PATH="$BUCKET/$BACKUP_OBJECT_KEY"
    VERIFY_FILE="$RUNNER_TEMP/otyapoint-d1-verify-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT.sql"
    # A failed read-back must stop the migration. Nothing is restored to D1.
    aws --endpoint-url "$R2_ENDPOINT" s3 cp "$BACKUP_FILE" "s3://$OBJECT_PATH" --content-type application/sql --only-show-errors --no-progress
    aws --endpoint-url "$R2_ENDPOINT" s3 cp "s3://$OBJECT_PATH" "$VERIFY_FILE" --only-show-errors --no-progress
    ACTUAL_SHA256="$(sha256sum "$VERIFY_FILE" | cut -d ' ' -f1)"
    ACTUAL_BYTES="$(wc -c < "$VERIFY_FILE" | tr -d ' ')"
    test "$ACTUAL_SHA256" = "$EXPECTED_SHA256" || fail "R2 read-back SHA-256 does not match the source export."
    test "$ACTUAL_BYTES" = "$EXPECTED_BYTES" || fail "R2 read-back byte count does not match the source export."
    echo "Verified private R2 backup: $OBJECT_PATH ($ACTUAL_BYTES bytes; SHA-256 $ACTUAL_SHA256)."
    ;;
  *) fail "Expected preflight or verify." ;;
esac
