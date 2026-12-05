import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET() {
  let derivIdentityStorageReady = false;
  try {
    const { error } = await createAdminClient().from("external_identities").select("provider_subject").limit(1);
    derivIdentityStorageReady = !error;
    if (error) console.error("deriv_identity_health_check_failed", { code: error.code, message: error.message, details: error.details, hint: error.hint });
  } catch {
    console.error("deriv_identity_health_check_failed", { reason: "admin_client_unavailable" });
  }
  return NextResponse.json({ status: "ok", tradingEnabled: false, integrations: { supabaseConfigured: Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)), derivIdentityStorageReady, derivOAuthConfigured: Boolean(process.env.DERIV_CLIENT_ID && process.env.DERIV_REDIRECT_URI && process.env.DERIV_TOKEN_ENCRYPTION_KEY), marketData: "browser public WebSocket; per-session status shown in dashboard" } }, { headers: { "Cache-Control": "no-store" } });
}
