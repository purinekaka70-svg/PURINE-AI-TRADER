import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

const allowedNext = new Set(["/dashboard", "/reset-password"]);

export async function GET(request: NextRequest) {
  const requestUrl = new URL(request.url);
  const tokenHash = requestUrl.searchParams.get("token_hash");
  const type = z.enum(["signup", "recovery", "email", "email_change", "invite", "magiclink"]).safeParse(requestUrl.searchParams.get("type"));
  const nextValue = requestUrl.searchParams.get("next") ?? "/dashboard";
  const next = allowedNext.has(nextValue) ? nextValue : "/dashboard";
  if (!tokenHash || !type.success || tokenHash.length > 512) return NextResponse.redirect(new URL("/login?error=The+verification+link+is+invalid+or+expired.", requestUrl.origin));
  const supabase = await createClient();
  const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: type.data });
  if (error) return NextResponse.redirect(new URL("/login?error=The+verification+link+is+invalid+or+expired.", requestUrl.origin));
  return NextResponse.redirect(new URL(next, requestUrl.origin));
}
