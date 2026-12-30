import test from "node:test";
import assert from "node:assert/strict";
import {verifySandboxAccess} from "../src/sandbox-access.mjs";

const key=await crypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},true,["sign","verify"]);
const pub={...await crypto.subtle.exportKey("jwk",key.publicKey),kid:"fixture-key",alg:"RS256",use:"sig"};
const now=Math.floor(Date.now()/1000);
const env=(name,keys=[pub],fetchedAt=now-10)=>{const issuer="https://synthetic-"+name+".cloudflareaccess.com";return {ENVIRONMENT:"staging",ATLAS_SANDBOX_ACCESS_ISSUER:issuer,ATLAS_SANDBOX_ACCESS_AUD:"a".repeat(64),ATLAS_SANDBOX_ACCESS_EMAIL:"tester@example.test",ATLAS_SANDBOX_ACCESS_JWKS_SNAPSHOT:JSON.stringify({issuer,fetchedAt,keys})};};
const token=async(e,changes={},header={alg:"RS256",kid:pub.kid})=>{const b64=v=>Buffer.from(v).toString("base64url");const sign=b64(JSON.stringify(header))+"."+b64(JSON.stringify({iss:e.ATLAS_SANDBOX_ACCESS_ISSUER,aud:[e.ATLAS_SANDBOX_ACCESS_AUD],type:"app",sub:"fixture",email:e.ATLAS_SANDBOX_ACCESS_EMAIL,iat:now-20,nbf:now-20,exp:now+300,...changes}));return sign+"."+b64(await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key.privateKey,new TextEncoder().encode(sign)));};
const failure=async()=>{throw new TypeError("fetch failed");};
test("valid signed token works with a fresh issuer-scoped snapshot on transport failure",async()=>{const e=env("valid");assert.equal(await verifySandboxAccess(await token(e),e,failure,now),true);});
test("snapshot must expire, match issuer, and belong only to staging",async()=>{for(const e of [env("expired",[pub],now-21600),env("future",[pub],now+1),{...env("wrong"),ATLAS_SANDBOX_ACCESS_JWKS_SNAPSHOT:env("other").ATLAS_SANDBOX_ACCESS_JWKS_SNAPSHOT},{...env("prod"),ENVIRONMENT:"production"}, {...env("missing"),ATLAS_SANDBOX_ACCESS_JWKS_SNAPSHOT:undefined}])assert.equal(await verifySandboxAccess(await token(e),e,failure,now),false);});
test("forged signature, JWT key URL, claims, expiry and duplicate keys fail closed",async()=>{const e=env("forged");const valid=await token(e);assert.equal(await verifySandboxAccess(valid.replace(/\.[^.]+$/,".AAAA"),e,failure,now),false);for(const c of [{email:"wrong@example.test"},{aud:["b".repeat(64)]},{exp:now},{iss:"https://not-trusted.example"},{type:"service"}])assert.equal(await verifySandboxAccess(await token(e,c),e,failure,now),false);assert.equal(await verifySandboxAccess(await token(e,{}, {alg:"RS256",kid:pub.kid,jku:"https://attacker.invalid"}),e,failure,now),false);const duplicate=env("duplicate",[pub,pub]);assert.equal(await verifySandboxAccess(await token(duplicate),duplicate,failure,now),false);});
test("authoritative HTTP response or invalid document never uses the snapshot",async()=>{for(const [name,f] of [["http",async()=>new Response("denied",{status:403})],["json",async()=>new Response("not-json")],["empty",async()=>Response.json({keys:[]})],["different",async()=>Response.json({keys:[{...pub,kid:"different"}]})]]){const e=env(name);assert.equal(await verifySandboxAccess(await token(e),e,f,now),false);}});
test("unknown key refreshes after cooldown and fresh remote keys take precedence",async()=>{const e=env("rotation");let calls=0;const f=async(url,init)=>{assert.equal(url,e.ATLAS_SANDBOX_ACCESS_ISSUER+"/cdn-cgi/access/certs");assert.equal(init.redirect,"manual");calls++;return Response.json({keys:[calls===1?{...pub,kid:"old"}:pub]});};const jwt=await token(e);assert.equal(await verifySandboxAccess(jwt,e,f,now),false);assert.equal(await verifySandboxAccess(jwt,e,f,now+1),false);assert.equal(calls,1);assert.equal(await verifySandboxAccess(jwt,e,f,now+31),true);assert.equal(calls,2);});
test("fresh issuer keys verify a real signature without an emergency snapshot",async()=>{
  for(const [name,snapshot] of [["live-only","{}"],["expired-live",undefined]]){
    const e={...env(name,[pub],now-21600),...(snapshot===undefined?{}:{ATLAS_SANDBOX_ACCESS_JWKS_SNAPSHOT:snapshot})};
    const f=async(url,opts)=>{assert.equal(url,e.ATLAS_SANDBOX_ACCESS_ISSUER+"/cdn-cgi/access/certs");assert.equal(opts.redirect,"manual");assert.ok(opts.signal instanceof AbortSignal);return Response.json({keys:[pub]});};
    assert.equal(await verifySandboxAccess(await token(e),e,f,now),true);
    assert.equal(await verifySandboxAccess((await token(e)).replace(/\.[^.]+$/,".AAAA"),e,f,now),false);
    assert.equal(await verifySandboxAccess(await token(e,{email:"wrong@example.test"}),e,f,now),false);
    assert.equal(await verifySandboxAccess(await token(e,{aud:["b".repeat(64)]}),e,f,now),false);
    assert.equal(await verifySandboxAccess(await token(e,{exp:now}),e,f,now),false);
    assert.equal(await verifySandboxAccess(await token(e,{iss:"https://wrong.example"}),e,f,now),false);
  }
});
test("live-only mode refuses transport failure, even for a correctly signed JWT",async()=>{const e={...env("no-fallback"),ATLAS_SANDBOX_ACCESS_JWKS_SNAPSHOT:"{}"};assert.equal(await verifySandboxAccess(await token(e),e,failure,now),false);});

