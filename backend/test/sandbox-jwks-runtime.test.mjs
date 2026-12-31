import test from 'node:test';
import assert from 'node:assert/strict';
import { verifySandboxAccess } from '../src/sandbox-access.mjs';

const now=Math.floor(Date.now()/1000);
const env={ATLAS_SANDBOX_ACCESS_ISSUER:'https://sandbox-fetch-fixture.cloudflareaccess.com',ATLAS_SANDBOX_ACCESS_AUD:'b'.repeat(64),ATLAS_SANDBOX_ACCESS_EMAIL:'tester@example.test'};
const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const pub={...await crypto.subtle.exportKey('jwk',pair.publicKey),kid:'fixture-key',alg:'RS256',use:'sig'};
async function token(settings=env,changes={}){
 const head=Buffer.from(JSON.stringify({alg:'RS256',kid:pub.kid})).toString('base64url');
 const body=Buffer.from(JSON.stringify({iss:settings.ATLAS_SANDBOX_ACCESS_ISSUER,aud:[settings.ATLAS_SANDBOX_ACCESS_AUD],type:'app',sub:'fixture-subject',email:settings.ATLAS_SANDBOX_ACCESS_EMAIL,iat:now-10,nbf:now-10,exp:now+300,...changes})).toString('base64url');
 const signature=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',pair.privateKey,new TextEncoder().encode(head+'.'+body));
 return `${head}.${body}.${Buffer.from(signature).toString('base64url')}`;
}

test('default Access JWKS fetch preserves the Workers global receiver and verifies actual RSA signature',async()=>{
 const original=globalThis.fetch; let calls=0;
 globalThis.fetch=async function(url, options){if(this!==globalThis)throw new TypeError('Illegal invocation');calls++;assert.equal(url,env.ATLAS_SANDBOX_ACCESS_ISSUER+'/cdn-cgi/access/certs');assert.equal(options.redirect,'manual');return Response.json({keys:[pub]});};
 try {assert.equal(await verifySandboxAccess(await token(),env,undefined,now),true);assert.equal(calls,1);assert.equal(await verifySandboxAccess(await token(env,{email:'wrong@example.test'}),env,undefined,now),false);assert.equal(calls,1);}finally{globalThis.fetch=original;}
});
test('JWKS network failure remains fail-closed; no alternate issuer, no header-only trust',async()=>{
 const settings={...env,ATLAS_SANDBOX_ACCESS_ISSUER:'https://sandbox-outage-fixture.cloudflareaccess.com'};
 assert.equal(await verifySandboxAccess(await token(settings),settings,async()=>{throw new TypeError('fixture unavailable')},now),false);
});
