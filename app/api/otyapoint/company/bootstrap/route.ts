import { proxyOpointRequest } from "@/lib/server/otya-runtime";

export const dynamic = "force-dynamic";

// Only the pre-authorized, verified first owner of this single-company installation.
export async function POST(request: Request): Promise<Response> {
  return proxyOpointRequest(request, "/v1/companies", {
    requireSameOrigin: true,
    requireOwnerBootstrap: true,
    maxBodyBytes: 4_096,
  });
}
