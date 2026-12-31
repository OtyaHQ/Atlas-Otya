import test from "node:test";
import assert from "node:assert/strict";
import { verifyBackupToken } from "./verify-backup-token.mjs";

const now = Date.parse("2026-12-31T00:00:00Z");
const accountId = "a".repeat(32);
const token = "synthetic-fixture-token";
const active = { id: "b".repeat(32), status: "active" };
const fixture = (result, status = 200) => async (url, options) => {
  assert.equal(url, "https://api.cloudflare.com/client/v4/accounts/" + accountId + "/tokens/verify");
  assert.equal(options.headers.Authorization, "Bearer " + token);
  assert.equal(options.redirect, "error");
  assert.ok(options.signal instanceof AbortSignal);
  return Response.json({ success: status === 200, result }, { status });
};
const verify = (result, status) => verifyBackupToken({ accountId, token, now, fetcher: fixture(result, status) });

test("active token due to expire triggers a bounded rotation warning", async () => {
  assert.deepEqual(await verify({ ...active, expires_on: "2027-01-07T00:00:00Z" }), { expiryStatus: "rotate", daysRemaining: 7 });
  assert.deepEqual(await verify({ ...active, expires_on: "2027-01-30T00:00:00Z" }), { expiryStatus: "valid", daysRemaining: 30 });
});
test("provider omission is reported as unknown without inventing an expiration", async () => {
  assert.deepEqual(await verify(active), { expiryStatus: "unknown" });
});
test("expired, disabled, invalid response, or malformed credential fails closed", async () => {
  for (const result of [{ ...active, status: "disabled" }, { ...active, expires_on: "2026-12-31T00:00:00Z" }, { ...active, expires_on: "bad" }, { ...active, id: "invalid" }, null]) {
    await assert.rejects(verify(result));
  }
  await assert.rejects(verify(active, 403), /inactive or cannot be verified/);
  await assert.rejects(verifyBackupToken({ accountId, token: "", fetcher: () => assert.fail("must not call provider") }), /missing or invalid/);
});
test("raw provider transport errors cannot disclose credentials or signed URLs", async () => {
  await assert.rejects(verifyBackupToken({ accountId, token, now, fetcher: async () => { throw new Error("private provider response " + token); } }),
    error => error.message === "Dedicated backup account token verification failed.");
});
