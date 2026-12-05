import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { DERIV_TOKEN_COOKIE } from "@/lib/deriv/token-cookie";
import { createAdminClient } from "@/lib/supabase/admin";

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(request.url).origin) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  const supabase = await createClient();
  const { data: claimsData } = await supabase.auth.getClaims();
  const claims = claimsData?.claims;
  if (!claims?.sub) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const cookieStore = await cookies();
  cookieStore.delete(DERIV_TOKEN_COOKIE);
  try {
    const admin = createAdminClient();
    await admin.from("broker_connections").update({ connection_status: "disconnected", updated_at: new Date().toISOString() }).eq("user_id", claims.sub).eq("broker", "deriv");
  } catch { /* The local token is still removed; DB status is refreshed during the next successful OAuth login. */ }
  return NextResponse.json({ connected: false }, { headers: { "Cache-Control": "private, no-store" } });
}
