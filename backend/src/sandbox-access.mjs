// Cloudflare Access application JWT validation for the owner-only company sandbox.
// This is a staging adapter; never import it into production entrypoints.
const cache = new Map();
const MAX_SNAPSHOT_AGE = 6 * 60 * 60;
const REFRESH_COOLDOWN = 30;
// Staging diagnostics contain fixed failure categories, not tokens or claims.
function denied(reason) { console.warn("atlas-sandbox-auth-denied", {reason}); return false; }
const enc = new TextEncoder(), dec = new TextDecoder("utf-8",{fatal:true});
const segment = /^[A-Za-z0-9_-]+$/;
function bytes(value) {
  if(!segment.test(value)||value.length%4===1)throw new Error("bad segment");
  return Uint8Array.from(atob(value.replaceAll("-","+").replaceAll("_","/").padEnd(Math.ceil(value.length/4)*4,"=")),c=>c.charCodeAt(0));
}
async function readKeys(response) {
  if(!response.ok||!response.body)return null;
  const reader=response.body.getReader(), buffer=new Uint8Array(32768);let offset=0;
  try { while(true){const {done,value}=await reader.read();if(done)break;if(offset+value.byteLength>buffer.length){await reader.cancel();return null;}buffer.set(value,offset);offset+=value.byteLength;}return JSON.parse(dec.decode(buffer.subarray(0,offset))); }
  finally {reader.releaseLock();}
}
// Emergency configuration is not a trust bypass: only keys fetched from the
// configured issuer by the deployment workflow, bounded to six hours, can be used.
// Do not accept a snapshot from the request, the JWT, or a production environment.
function configuredSnapshot(env, issuer, now) {
  if (env.ENVIRONMENT !== "staging" || typeof env.ATLAS_SANDBOX_ACCESS_JWKS_SNAPSHOT !== "string" ||
      env.ATLAS_SANDBOX_ACCESS_JWKS_SNAPSHOT.length > 32768) return null;
  try {
    const snapshot = JSON.parse(env.ATLAS_SANDBOX_ACCESS_JWKS_SNAPSHOT);
    if (snapshot.issuer !== issuer || !Number.isSafeInteger(snapshot.fetchedAt) ||
        snapshot.fetchedAt > now || now - snapshot.fetchedAt >= MAX_SNAPSHOT_AGE ||
        !Array.isArray(snapshot.keys) || snapshot.keys.length === 0 || snapshot.keys.length > 10) return null;
    return snapshot.keys;
  } catch { return null; }
}
function matchingKeys(keys, kid) {
  return keys.filter(k=>k && k.kid===kid&&k.kty==="RSA"&&(!k.alg||k.alg==="RS256")&&(!k.use||k.use==="sig"));
}
async function fetchJwks(issuer, fetchKeys, now) {
  // Construct cancellation in the active invocation rather than depending on
  // static AbortSignal.timeout support. Bound both headers and body reads.
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),5000);
  try {
    let response;
    try { response=await fetchKeys(issuer+"/cdn-cgi/access/certs",{redirect:"manual",signal:controller.signal,headers:{accept:"application/json"}}); }
    catch(error) {
      if (["TypeError","AbortError","TimeoutError"].includes(error?.name)) {
        const failure = new Error("trusted signing-key transport unavailable");
        failure.name = "JwksTransportError";
        throw failure;
      }
      throw error;
    }
    if(response.redirected) return null;
    const keys=await readKeys(response);
    if(!Array.isArray(keys?.keys)||keys.keys.length===0||keys.keys.length>10) return null;
    const entry={keys:keys.keys,expires:now+300,refreshedAt:now};
    cache.set(issuer,entry);
    return entry;
  } finally {
    clearTimeout(timer);
  }
}
export async function verifySandboxAccess(token, env, fetchKeys=(input,init)=>globalThis.fetch(input,init), now=Math.floor(Date.now()/1000)) {
  const issuer=env.ATLAS_SANDBOX_ACCESS_ISSUER, audience=env.ATLAS_SANDBOX_ACCESS_AUD, email=env.ATLAS_SANDBOX_ACCESS_EMAIL;
  if(typeof issuer!=="string"||!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer)||typeof audience!=="string"||! /^[A-Za-z0-9_-]{32,128}$/.test(audience)||typeof email!=="string"||email.length>254||! /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return false;
  if(typeof token!=="string"||token.length>8192)return false;
  let phase="decode";
  try {
    const parts=token.split(".");if(parts.length!==3)return false;
    const [h,p,s]=parts, header=JSON.parse(dec.decode(bytes(h))), claim=JSON.parse(dec.decode(bytes(p)));
    if(header.alg!=="RS256"||typeof header.kid!=="string"||! /^[A-Za-z0-9_-]{1,128}$/.test(header.kid)||header.jku||header.jwk||header.x5u||header.crit)return false;
    if(claim.iss!==issuer||!Array.isArray(claim.aud)||!claim.aud.includes(audience)||claim.type!=="app"||typeof claim.sub!=="string"||!claim.sub||typeof claim.email!=="string"||claim.email.toLowerCase()!==email.toLowerCase())return false;
    if(![claim.exp,claim.nbf,claim.iat].every(Number.isSafeInteger)||claim.exp<=now||claim.nbf>now||claim.iat>now+60||claim.exp<=claim.iat)return false;
    phase="jwks_fetch";
    let jwks=cache.get(issuer);
    let candidates;
    try {
      // Refresh the trusted issuer on an unknown kid (with a bounded cooldown)
      // so legitimate key rotations do not have to wait for the full cache TTL.
      if(!jwks||jwks.expires<=now||
          (matchingKeys(jwks.keys,header.kid).length===0&&now-jwks.refreshedAt>=REFRESH_COOLDOWN)){
        phase="jwks_fetch";
        jwks=await fetchJwks(issuer,fetchKeys,now);
        if(!jwks)return denied("jwks_response");
      }
      candidates=matchingKeys(jwks.keys,header.kid);
    } catch(error) {
      // Only a transport failure may use the short-lived deployment snapshot.
      // An HTTP response, malformed JWKS, or missing/ambiguous key fails closed.
      if(error?.name!=="JwksTransportError") throw error;
      const snapshot=configuredSnapshot(env,issuer,now);
      if(!snapshot)return denied("jwks_transport_unavailable");
      candidates=matchingKeys(snapshot,header.kid);
      if(candidates.length!==1)return denied("snapshot_signing_key");
      console.warn("atlas-sandbox-jwks-snapshot-used");
    }
    if(candidates.length!==1)return denied("signing_key");
    phase="key_import";
    const key=await crypto.subtle.importKey("jwk",candidates[0],{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["verify"]);
    phase="signature_verify";
    return (await crypto.subtle.verify("RSASSA-PKCS1-v1_5",key,bytes(s),enc.encode(h+"."+p))) || denied("signature");
  } catch (error) {return denied("exception_"+phase+"_"+(["TypeError","DataError","OperationError","NotSupportedError","AbortError","TimeoutError","SyntaxError","Error"].includes(error?.name)?error.name:"other"));}
}


