import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {dashboardTarget} from "../config/dashboard-targets.mjs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("Atlas entry routes use the same OID workspace and retire password sign-in", () => {
  const middleware = read("middleware.ts");
  assert.match(middleware, /pathname === "\/" \|\| pathname === "\/login"/);
  assert.match(middleware, /new URL\(pathname === "\/" \? "\/workspace" : "\/workspace\/sign-in", request\.url\)/);
  assert.match(middleware, /NextResponse\.redirect\(target, 303\)/);
  assert.ok(middleware.indexOf("NextResponse.redirect(target, 303)") < middleware.indexOf("createServerClient(url"));
  assert.match(read("app/page.tsx"), /redirect\("\/workspace"\)/);
  assert.match(read("app/login/page.tsx"), /redirect\("\/workspace\/sign-in"\)/);
  const retired = read("app/login/actions.ts");
  assert.match(retired, /redirect\("\/workspace\/sign-in"\)/);
  assert.doesNotMatch(retired, /formData|signInWithPassword|createSupabaseServerClient/);
  const signIn = read("app/workspace/otp-sign-in.tsx");
  assert.match(signIn, /src="\/otya-master-icon\.png"/);
  assert.match(signIn, /Send sign-in code/);
  assert.doesNotMatch(signIn, /type="password"/);
});

test("staging dashboard uses only staging service bindings", () => {
  const config = read("cloudflare.config.ts");
  assert.equal(dashboardTarget("staging").identity, "oid-staging");
  assert.match(config, /worker: target\.identity/);
  assert.equal(dashboardTarget("staging").api, "atlas-api-staging");
  assert.match(config, /worker: target\.api/);
  assert.match(config, /workersDev: false/);
  assert.match(config, /previewUrls: false/);
});
