import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

/**
 * Next.js proxy that refreshes the Supabase auth token on every request.
 * This is the official Supabase pattern for Next.js App Router.
 */
export async function proxy(request: NextRequest) {
  // The mock coach route authenticates every method through authenticateServerRequest.
  // Its route handler uses the cookie-aware server client (which can persist refreshes
  // itself), so running Supabase getUser here as well duplicates remote validation.
  // Restrict this to the exact route; dashboard rendering still uses the proxy.
  if (request.nextUrl.pathname === "/api/v2/rj_interview/ai-mock-interview-coach") {
    return NextResponse.next({ request });
  }
  // Skip cookie refresh for mobile requests using Bearer token auth
  if (request.nextUrl.pathname === "/" || request.headers.get("authorization")?.startsWith("Bearer ")) {
    return NextResponse.next({ request });
  }

  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    const staleCookies = request.cookies
      .getAll()
      .filter((c) => c.name.startsWith("sb-"));
    for (const { name } of staleCookies) {
      supabaseResponse.cookies.delete(name);
    }
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    "/((?!api/v2/rj_interview/ai-mock-interview-coach$|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
