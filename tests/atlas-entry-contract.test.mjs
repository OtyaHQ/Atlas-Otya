import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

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
  assert.match(config, /worker: "oid-staging"/);
  assert.match(config, /worker: "atlas-api-staging"/);
  assert.match(config, /workersDev: false/);
  assert.match(config, /previewUrls: false/);
});


test("official Atlas hosts reject duplicate legacy surfaces and never cache private routes", async () => {
  const { registerHooks } = await import("node:module");
  const nextStub = 'data:text/javascript,' + encodeURIComponent('export class NextResponse extends Response { static next() { return new NextResponse(null); } static redirect(url,status) { return new NextResponse(null,{status,headers:{location:String(url)}}); }}');
  const supabaseStub = 'data:text/javascript,' + encodeURIComponent('export function createServerClient() { throw Error("Legacy auth must never be reached from official Atlas hosts"); }');
  const hooks = registerHooks({resolve(specifier,context,next) {
    if (specifier === "next/server") return {url:nextStub,shortCircuit:true};
    if (specifier === "@supabase/ssr") return {url:supabaseStub,shortCircuit:true};
    return next(specifier,context);
  }});
  try {
    const { middleware } = await import("../middleware.ts");
    for (const host of ["atlas.otya.site","atlas-staging.otya.site"]) {
      for (const [path,status] of [["/",303],["/login",303],["/workspace",200],["/workspace/sign-in",200],["/workspace/invitations/accept",200],["/api/otyapoint/session",200],["/management/staff",404],["/api/legacy",404],["/dashboard",404],["/robots.txt",200]]) {
        const url = new URL("https://" + host + path);
        const response = await middleware({ url:url.href, nextUrl:url });
        assert.equal(response.status,status,path);
        assert.match(response.headers.get("X-Robots-Tag"), /noindex/);
        assert.match(response.headers.get("Cache-Control"), /no-store/);
        if (path === "/robots.txt") assert.match(await response.text(), /Disallow: \\//);
      }
    }
  } finally { hooks.deregister(); }
});

test("invitation sign-in return target is fixed, never a caller-supplied redirect", () => {
  assert.match(read("app/layout.tsx"), /robots: \\{ index: false, follow: false/);
  assert.match(read("app/workspace/invitations/accept/accept-client.tsx"), /\\/workspace\\/sign-in\\?intent=invitation/);
  assert.match(read("app/workspace/otp-sign-in.tsx"), /get\\("intent"\\) === "invitation"/);
  assert.match(read("app/workspace/otp-sign-in.tsx"), /invitationIntent \\? "\\/workspace\\/invitations\\/accept" : "\\/workspace"/);
});
