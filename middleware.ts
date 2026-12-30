import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

function privateResponse(response: NextResponse) {
  response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("Cache-Control", "private, no-store, max-age=0");
  return response;
}

export async function middleware(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  // The public entry for the private Atlas dashboard is the OID workspace.
  // Never forward a legacy password form or its query string to the new entry.
  if (pathname === "/" || pathname === "/login") {
    const target = new URL(pathname === "/" ? "/workspace" : "/workspace/sign-in", request.url);
    return privateResponse(NextResponse.redirect(target, 303));
  }
  const isOtyaWorkspace = pathname === "/workspace" || pathname.startsWith("/workspace/");
  const isOtyaApi = pathname === "/api/otyapoint" || pathname.startsWith("/api/otyapoint/");
  // Otya ID sessions are verified by server-only BFF routes; legacy pages remain on Supabase.
  if (isOtyaWorkspace || isOtyaApi) return privateResponse(NextResponse.next({ request }));

  // The live Atlas domains expose only the canonical OID workspace. Preserve
  // legacy source for local recovery; do not expose its duplicate login/API.
  if (["atlas.otya.site", "atlas-staging.otya.site"].includes(request.nextUrl.hostname)) {
    if (pathname === "/robots.txt") return new NextResponse("User-agent: *\nDisallow: /\n", { headers: { "Content-Type": "text/plain; charset=utf-8", "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "private, no-store" } });
    return privateResponse(new NextResponse("Not found", { status: 404 }));
  }

  let response = NextResponse.next({ request });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    if (request.nextUrl.pathname === "/login") return response;
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    loginUrl.searchParams.set("error", "auth-not-configured");
    return NextResponse.redirect(loginUrl);
  }

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  const { data: { user } } = await supabase.auth.getUser();
  const isLogin = request.nextUrl.pathname === "/login";
  if (!user && !isLogin) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    loginUrl.searchParams.set("next", request.nextUrl.pathname);
    return NextResponse.redirect(loginUrl);
  }

  // Keep /login reachable for authenticated users; server-side staff checks
  // prevent redirect loops for accounts without an active staff profile.
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
