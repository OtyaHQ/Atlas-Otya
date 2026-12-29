// Cloudflare Access application JWT validation for the owner-only company sandbox.
// This is a staging adapter; never import it into production entrypoints.
const cache = new Map();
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
    if(!jwks||jwks.expires<=now){
      const response=await fetchKeys(issuer+"/cdn-cgi/access/certs",{redirect:"error",signal:AbortSignal.timeout(5000),headers:{accept:"application/json"}});
      phase="jwks_read";
      const keys=await readKeys(response);
      if(!Array.isArray(keys?.keys)||keys.keys.length>10)return denied("jwks_response");
      jwks={keys:keys.keys,expires:now+300};cache.set(issuer,jwks);
    }
    const candidates=jwks.keys.filter(k=>k.kid===header.kid&&k.kty==="RSA"&&(!k.alg||k.alg==="RS256")&&(!k.use||k.use==="sig"));
    if(candidates.length!==1)return denied("signing_key");
    phase="key_import";
    const key=await crypto.subtle.importKey("jwk",candidates[0],{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["verify"]);
    phase="signature_verify";
    return (await crypto.subtle.verify("RSASSA-PKCS1-v1_5",key,bytes(s),enc.encode(h+"."+p))) || denied("signature");
  } catch (error) {return denied("exception_"+phase+"_"+(["TypeError","DataError","OperationError","NotSupportedError","AbortError","TimeoutError","SyntaxError","Error"].includes(error?.name)?error.name:"other"));}
}

