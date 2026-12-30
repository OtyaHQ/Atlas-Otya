import { readFile, writeFile, appendFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const disabled = ["PAYMENT_EXECUTION_ENABLED","PROVIDER_EXECUTION_ENABLED","AI_ENABLED","PHONE_VERIFICATION_ENABLED","ACCOUNT_EVENT_EMAIL_ENABLED","QUICKTELLER_WEBHOOK_MONITORING_ENABLED","CLIENT_AUTOMATIC_RECEIPTS_ENABLED","CLIENT_RECEIPT_HISTORY_ENABLED","AGENCY_RECORDING_ENABLED"];
const requireThat = (ok, reason) => { if(!ok) throw new Error(reason); };
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const issuerPattern = /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/;
const publicRoutingFlag = "global_fetch_strictly_public";
export function selectSnapshot(mode, snapshot) {
  requireThat(mode === "live-only" || mode === "emergency-snapshot", "Explicit key mode is required");
  return mode === "live-only" ? "{}" : snapshot;
}
export function inspect(settings, subdomain, deployment, expectedVersion) {
  const bindings=settings?.bindings;
  requireThat(Array.isArray(bindings),"Cannot read API settings");
  const value=name=>bindings.find(b=>b.name===name);
  const vars=Object.fromEntries(bindings.filter(b=>b.type==="plain_text").map(b=>[b.name,b.text]));
  requireThat(vars.ENVIRONMENT==="staging" && vars.ATLAS_SANDBOX_ACCESS_ENABLED==="true" && vars.STAGING_OPERATIONS_REHEARSAL_ENABLED==="true" && /^synthetic-[a-z0-9-]{1,60}$/.test(vars.STAGING_REHEARSAL_COMPANY_ID||""),"Not the approved isolated owner sandbox");
  requireThat(issuerPattern.test(vars.ATLAS_SANDBOX_ACCESS_ISSUER||"") && /^[A-Za-z0-9_-]{32,128}$/.test(vars.ATLAS_SANDBOX_ACCESS_AUD||"") && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(vars.ATLAS_SANDBOX_ACCESS_EMAIL||""),"Missing pinned access configuration");
  requireThat(disabled.every(n=>vars[n]==="false"||(n==="AGENCY_RECORDING_ENABLED"&&vars[n]===undefined)),"Provider, payment or AI execution is enabled");
  requireThat(value("DB")?.type==="d1" && value("DB").id==="2c2d9012-9062-49c2-aac3-119aeb782b6a" && value("OID")?.type==="service" && value("OID").service==="oid-staging" && value("OID_STAGING_ACCESS_TOKEN")?.type==="secret_text","Unexpected identity or database binding");
  requireThat(subdomain?.enabled===false&&subdomain?.previews_enabled===false,"Public Worker URL is enabled");
  const active=deployment?.versions;
  requireThat(Array.isArray(active)&&active.length===1&&active[0].percentage===100&&uuid.test(active[0].version_id),"No single active version");
  if(expectedVersion)requireThat(uuid.test(expectedVersion)&&active[0].version_id===expectedVersion,"Current version changed; stop and review");
  const flags=settings.compatibility_flags??[];
  requireThat(Array.isArray(flags)&&flags.every(f=>f===publicRoutingFlag)&&new Set(flags).size===flags.length,"Unexpected staging compatibility flags");
  return {bindings,vars,version:active[0].version_id,flags};
}
export async function fetchSnapshot(issuer, fetchImpl=fetch, now=Math.floor(Date.now()/1000)) {
  requireThat(issuerPattern.test(issuer),"Invalid trusted issuer");
  const response=await fetchImpl(issuer+"/cdn-cgi/access/certs",{redirect:"manual",signal:AbortSignal.timeout(15000),headers:{accept:"application/json"}});
  requireThat(response.ok&&response.body,"Trusted JWKS endpoint unavailable");
  const reader=response.body.getReader(), buffer=new Uint8Array(32768);
  let offset=0;
  try { while(true){const {done,value}=await reader.read();if(done)break;if(offset+value.byteLength>buffer.length){await reader.cancel();throw new Error("Oversize trusted JWKS");}buffer.set(value,offset);offset+=value.byteLength;} }
  finally {reader.releaseLock();}
  const raw=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(buffer.subarray(0,offset)));
  requireThat(Array.isArray(raw.keys)&&raw.keys.length>0&&raw.keys.length<=10,"Invalid signing-key set");
  const kids=new Set();
  const keys=raw.keys.map(k=>{
    requireThat(k?.kty==="RSA"&&k.alg==="RS256"&&k.use==="sig"&&/^[A-Za-z0-9_-]{1,128}$/.test(k.kid||"")&&/^[A-Za-z0-9_-]{342,1024}$/.test(k.n||"")&&/^[A-Za-z0-9_-]{2,8}$/.test(k.e||"")&&!kids.has(k.kid),"Invalid or duplicate RSA verification key");
    kids.add(k.kid);
    return {kid:k.kid,kty:k.kty,alg:k.alg,use:k.use,e:k.e,n:k.n};
  });
  return JSON.stringify({issuer,fetchedAt:now,keys});
}
const state = async () => {
  const account=process.env.CLOUDFLARE_ACCOUNT_ID,token=process.env.CLOUDFLARE_API_TOKEN;
  requireThat(/^[a-f0-9]{32}$/.test(account||"")&&token,"Missing dedicated staging API credentials");
  const read=async suffix=>{const res=await fetch("https://api.cloudflare.com/client/v4/accounts/"+account+"/workers/scripts/atlas-api-staging/"+suffix,{headers:{authorization:"Bearer "+token},redirect:"error",signal:AbortSignal.timeout(15000)});const json=await res.json();requireThat(res.ok&&json.success===true,"Cannot verify staging API "+suffix);return json.result;};
  const [settings,subdomain,deployments]=await Promise.all(["settings","subdomain","deployments"].map(read));
  return [settings,subdomain,(deployments.deployments??deployments)[0]];
};
async function main(){
  const action=process.argv[2], baseline=process.env.BASELINE_FILE;
  requireThat(baseline,"Missing private temporary baseline path");
  if(action==="prepare"){
    requireThat(uuid.test(process.env.EXPECTED_VERSION||""),"Exact existing staging version is required");
    const observed=inspect(...await state(),process.env.EXPECTED_VERSION);
    // Prove that the pinned issuer served valid keys to CI. In live-only mode
    // discard these keys so a successful login proves the Worker transport.
    const snapshot=selectSnapshot(process.env.KEY_MODE,await fetchSnapshot(observed.vars.ATLAS_SANDBOX_ACCESS_ISSUER));
    // Only plain configuration and binding metadata, never secret values.
    const checks={vars:observed.vars,bindings:observed.bindings.map(({name,type,id,service})=>({name,type,id,service})),version:observed.version,snapshot};
    await writeFile(baseline,JSON.stringify(checks),{mode:0o600});
    await appendFile(process.env.GITHUB_ENV,"ATLAS_JWKS_SNAPSHOT="+snapshot+"\n");
    console.log("Staging isolation and trusted issuer response verified; key mode "+process.env.KEY_MODE+"; rollback version "+observed.version);
  }else if(action==="verify"){
    const before=JSON.parse(await readFile(baseline,"utf8"));
    const after=inspect(...await state());
    requireThat(after.version!==before.version,"Deployment did not create a new version");
    for(const [name,value] of Object.entries(before.vars)) if(name!=="ATLAS_SANDBOX_ACCESS_JWKS_SNAPSHOT")requireThat(after.vars[name]===value,"Existing staging variable changed: "+name);
    requireThat(after.vars.ATLAS_SANDBOX_ACCESS_JWKS_SNAPSHOT===before.snapshot,"Unexpected signing-key snapshot configuration");
    requireThat(after.flags.length===1&&after.flags[0]===publicRoutingFlag,"Public routing compatibility flag not installed");
    requireThat(after.bindings.length===before.bindings.length,"Unexpected binding count change");
    for(const b of before.bindings)requireThat(after.bindings.some(a=>a.name===b.name&&a.type===b.type&&a.id===b.id&&a.service===b.service),"Binding changed: "+b.name);
    console.log("New private staging version "+after.version+"; rollback "+before.version+"; live-only "+(before.snapshot==="{}"));
  }else throw new Error("Unknown action");
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(error=>{console.error("Staging auth release failed: "+error.message);process.exitCode=1;});

