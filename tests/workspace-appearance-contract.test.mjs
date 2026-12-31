import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("canonical workspace and all existing entry pages use the same scoped appearance selection", () => {
  for (const path of ["app/workspace/workspace-client.tsx","app/workspace/otp-sign-in.tsx","app/workspace/invitations/accept/accept-client.tsx"]) {
    const source = read(path);
    assert.match(source, /data-appearance=\{appearance\}/);
    assert.match(source, /<WorkspaceAppearanceControl\/>/);
    assert.doesNotMatch(source, /background: "#0c1422"|background: "#111e30"/);
    assert.doesNotMatch(source, /localStorage|sessionStorage/);
  }
  const prefs = read("app/workspace/appearance.tsx");
  assert.match(prefs,/const KEY = "opoint_web_appearance"/);
  assert.match(prefs,/function serverAppearance\(\): Appearance \{ return "light"; \}/);
  for(const mode of ["light","dark","system"]) assert.ok(prefs.includes('value="'+mode+'"'));
});

test("light default, explicit dark and device mode share semantic colors and reduced-motion rules", () => {
  const css = read("app/workspace/workspace-appearance.css");
  assert.match(css,/\.opoint-workspace-theme \{\s*color-scheme: light/);
  assert.match(css,/\[data-appearance="dark"\] \{\s*color-scheme: dark/);
  assert.match(css,/@media \(prefers-color-scheme: dark\) \{\s*\.opoint-workspace-theme\[data-appearance="system"\]/);
  assert.match(css,/prefers-reduced-motion: no-preference/);
  assert.match(css,/prefers-reduced-motion: reduce/);
  const views = read("app/workspace/browser-views.css");
  assert.match(views,/var\(--workspace-panel\)/);
  assert.match(views,/var\(--workspace-danger\)/);
  assert.doesNotMatch(views,/#111e30|#f0f4fa/);
});

test("OTP feedback is friendly and never exposes a backend error or exception", async () => {
  const { signInFeedback } = await import("../app/workspace/sign-in-feedback.ts");
  assert.match(signInFeedback("verify", 401, "TWO_FACTOR_REQUIRED"), /current email code.*authenticator/);
  assert.match(signInFeedback("verify", 401, "TWO_FACTOR_INVALID"), /only if the current one expires/);
  assert.match(signInFeedback("request", 429), /wait/);
  assert.match(signInFeedback("verify", 503), /temporarily unavailable/);
  assert.match(signInFeedback("request", 0), /connection/);
  assert.doesNotMatch(signInFeedback("verify", 401, "internal_provider_error"), /internal_provider_error/);
  assert.doesNotMatch(signInFeedback("request", 400, "unexpected"), /unexpected/);
});

test("OTP form serializes submissions and retains required security factors", () => {
  const source = read("app/workspace/otp-sign-in.tsx");
  assert.equal((source.match(/if \(inFlight\.current\) return;/g) || []).length, 2);
  assert.equal((source.match(/inFlight\.current = false;/g) || []).length, 2);
  assert.match(source, /aria-busy=\{busy\}/);
  assert.match(source, /codeInput\.current\?\.focus\(\)/);
  assert.match(source, /totp_code: totpCode\.trim\(\)/);
  assert.match(source, /recovery_code: recoveryCode\.trim\(\)/);
  assert.doesNotMatch(source, /result\.error|reason\.message/);
  assert.match(source, /\{twoFactorRequired && <>/);
  assert.match(source, /setTwoFactorRequired\(true\)/);
  const verify = source.split("async function verifyCode")[1].split("return (")[0];
  assert.doesNotMatch(verify, /setCode\(""/);
});

test("catalog validates product identity and renders only safe text fields", async () => {
  const { normalizedProducts, searchLoadedProducts } = await import("../app/workspace/catalog-data.ts");
  const products = normalizedProducts([{id:"1",name:"USB cable",sku:"CAB-12",barcode:"12345",currency:"UGX",selling_amount:5000,cost_amount:2000,status:{private:"not rendered"}}, {id:"2",name:"Adapter",sku:"ADP-20"}]);
  assert.equal(products[0].status, undefined);
  assert.equal(products[0].selling_amount, 5000);
  assert.equal(products[0].cost_amount, undefined);
  assert.deepEqual(searchLoadedProducts(products, "12345").map(p=>p.id), ["1"]);
  assert.deepEqual(searchLoadedProducts(products, " cab-12 ").map(p=>p.id), ["1"]);
  assert.deepEqual(searchLoadedProducts(products, "UNMATCHED"), []);
  assert.equal(searchLoadedProducts(products, "").length, 2);
  for (const input of [null, [{}], [{id:""}], [{id:"1"},{id:"1"}], [null]]) assert.throws(()=>normalizedProducts(input));
});
test("catalog performs company-scoped search and visibly bounds results and requests", () => {
  const source = read("app/workspace/product-catalog.tsx");
  assert.match(source, /Search by product, SKU or barcode/);
  assert.match(source, /params.set\("q", query\)/);
  assert.match(source, /More products may exist outside this view/);
  assert.match(source, /window.clearTimeout/);
  assert.match(source, /scope="col"/);
});

test("invitation acceptance requires a confirmed pending membership, not just 2xx", async () => {
  const { invitationFeedback } = await import("../app/workspace/invitations/accept/invitation-feedback.ts");
  const accepted = { data: { status: "PENDING", membershipId: "m1", companyId: "c1" } };
  assert.equal(invitationFeedback(201, accepted).kind, "accepted");
  for (const body of [null, {}, {data:{status:"PENDING"}}, {data:{...accepted.data,status:"ACTIVE"}}]) {
    assert.equal(invitationFeedback(201, body).kind, "error");
  }
  assert.equal(invitationFeedback(200, accepted).kind, "error");
  assert.equal(invitationFeedback(401, {}).kind, "sign-in");
  assert.match(invitationFeedback(409, {error:"company_membership_already_exists"}).message, /Check your workspace/);
  assert.doesNotMatch(invitationFeedback(500, {error:"private upstream detail"}).message, /private/);
  assert.match(invitationFeedback(429, {}).message, /Too many attempts/);
});
test("invitation submission is single-flight, bounded and does not display transport errors", () => {
  const source = read("app/workspace/invitations/accept/accept-client.tsx");
  assert.match(source, /if \(inFlight.current \|\| accepted\) return;/);
  assert.match(source, /AbortSignal.timeout\(15000\)/);
  assert.match(source, /aria-busy=\{busy\}/);
  assert.doesNotMatch(source, /reason\.message|result\.message/);
});


test("native Atlas sign-in uses a staff context and one responsive form without changing OTP endpoints", () => {
  const source=read("app/workspace/otp-sign-in.tsx"), css=read("app/workspace/workspace-appearance.css");
  assert.match(source,/className="atlas-auth-layout"/);
  assert.match(source,/Use the email your manager registered/);
  assert.match(source,/step === "email" \? "Sign in to Atlas" : "Check your email"/);
  assert.match(source,/STAGING — TEST DATA ONLY/);
  assert.match(source,/\/api\/otyapoint\/auth\/otp\/request/);
  assert.match(source,/\/api\/otyapoint\/auth\/otp\/verify/);
  assert.match(css,/\.atlas-auth-layout\s*\{[^}]*grid-template-columns:minmax\(0,\.9fr\) minmax\(0,1fr\)/);
  assert.match(css,/@media\(max-width:720px\)[\s\S]*grid-template-columns:1fr/);
});
