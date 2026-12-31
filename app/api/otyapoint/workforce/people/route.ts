import { hasSameOrigin, jsonResponse, proxyOpointRequest, readJsonBody } from "@/lib/server/otya-runtime";
import { resolveHrRead, resolveHrWrite } from "@/lib/server/hr-request.mjs";

export const dynamic = "force-dynamic";
type Target = { companyId:string; path:string; method:string; body?:Record<string,unknown> };

function scoped(request:Request, target:Target):Request {
  const url = new URL(request.url);
  url.search = new URLSearchParams({companyId:target.companyId}).toString();
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  return new Request(url, {method:target.method, headers, ...(target.body ? {body:JSON.stringify(target.body)} : {}), signal:request.signal});
}
export async function GET(request:Request):Promise<Response> {
  const target = resolveHrRead(new URL(request.url).searchParams);
  if (!target) return jsonResponse({error:"invalid_people_view"},400);
  return proxyOpointRequest(scoped(request,target),target.path);
}
export async function POST(request:Request):Promise<Response> {
  if (!hasSameOrigin(request)) return jsonResponse({error:"same_origin_required"},403);
  const parsed = await readJsonBody(request,8192);
  if ("error" in parsed) return jsonResponse({error:parsed.error},parsed.status);
  const target = resolveHrWrite(parsed.value);
  if (!target) return jsonResponse({error:"invalid_people_action"},400);
  return proxyOpointRequest(scoped(request,target),target.path,{requireSameOrigin:true,maxBodyBytes:8192});
}
