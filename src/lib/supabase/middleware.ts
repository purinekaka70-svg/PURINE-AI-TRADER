import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const isProtected = request.nextUrl.pathname.startsWith("/dashboard") || request.nextUrl.pathname.startsWith("/settings");
  if (!url || !key) {
    if (isProtected) {
      const destination = request.nextUrl.clone();
      destination.pathname = "/login";
      destination.searchParams.set("message", "Configure Supabase to enable private account access.");
      return NextResponse.redirect(destination);
    }
    return response;
  }
  const supabase = createServerClient(url, key, {
    cookieOptions: { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/" },
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(cookiesToSet, headers) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        for (const [name, value] of Object.entries(headers ?? {})) response.headers.set(name, value);
      },
    },
  });
  const { data: claimsData } = await supabase.auth.getClaims();
  const claims = claimsData?.claims;
  if (isProtected && !claims) {
    const destination = request.nextUrl.clone();
    destination.pathname = "/login";
    destination.searchParams.set("message", "Sign in to continue.");
    return NextResponse.redirect(destination);
  }
  if (claims && ["/login", "/signup"].includes(request.nextUrl.pathname)) {
    const destination = request.nextUrl.clone();
    destination.pathname = "/dashboard";
    destination.search = "";
    return NextResponse.redirect(destination);
  }
  return response;
}
