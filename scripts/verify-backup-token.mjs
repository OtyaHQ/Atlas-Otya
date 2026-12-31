// Verify the dedicated account-owned D1 export credential without logging token
// identifiers, values, raw provider responses, signed URLs, or backup contents.
import { pathToFileURL } from "node:url";

const DAY_MS = 24 * 60 * 60 * 1000;
export async function verifyBackupToken({ accountId, token, fetcher = fetch, now = Date.now() }) {
  if (!/^[a-f0-9]{32}$/.test(accountId || "") || typeof token !== "string" || !token.trim()) {
    throw new Error("Dedicated backup account or credential is missing or invalid.");
  }
  let response, body;
  try {
    response = await fetcher("https://api.cloudflare.com/client/v4/accounts/" + accountId + "/tokens/verify", {
      headers: { Authorization: "Bearer " + token },
      signal: AbortSignal.timeout(15000),
      redirect: "error",
    });
    body = await response.json();
  } catch {
    throw new Error("Dedicated backup account token verification failed.");
  }
  if (!response.ok || body?.success !== true || body?.result?.status !== "active" ||
      !/^[a-f0-9]{32}$/.test(body?.result?.id || "")) {
    throw new Error("Dedicated backup account token is inactive or cannot be verified.");
  }
  // Cloudflare's account-token verify endpoint exposes expires_on optionally.
  // An unknown expiry must be visible, not treated as proof of rotation.
  const expiry = body.result.expires_on;
  if (expiry == null || expiry === "") return { expiryStatus: "unknown" };
  const expiresAt = typeof expiry === "string" ? Date.parse(expiry) : NaN;
  if (!Number.isFinite(expiresAt) || expiresAt <= now) {
    throw new Error("Dedicated backup token expiration is invalid or has passed.");
  }
  const daysRemaining = Math.ceil((expiresAt - now) / DAY_MS);
  return { expiryStatus: daysRemaining <= 14 ? "rotate" : "valid", daysRemaining };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await verifyBackupToken({
      accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
      token: process.env.CLOUDFLARE_API_TOKEN,
    });
    console.log("Dedicated backup account token is active.");
    if (result.expiryStatus === "rotate") {
      console.log(`::warning::Dedicated Atlas D1 backup token expires within ${result.daysRemaining} days. Rotate using the protected production environment secret.`);
    } else if (result.expiryStatus === "unknown") {
      console.log("::warning::Dedicated Atlas D1 backup token expiry not reported; verify expiry in Cloudflare.");
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
