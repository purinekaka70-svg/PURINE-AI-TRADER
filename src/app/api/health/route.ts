import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET() {
  let derivIdentityStorageReady = false;
  let brokerConnectionsStorageReady = false;
  let userProfilesStorageReady = false;
  let supabaseProjectRef: string | null = null;
  try {
    const hostname = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").hostname;
    if (hostname.endsWith(".supabase.co")) supabaseProjectRef = hostname.slice(0, -".supabase.co".length);
  } catch { /* Report the project reference as unavailable. */ }
  try {
    const admin = createAdminClient();
    const [identity, broker, profile] = await Promise.all([
      admin.from("external_identities").select("provider_subject").limit(1),
      admin.from("broker_connections").select("account_id").limit(1),
      admin.from("user_profiles").select("id").limit(1),
    ]);
    derivIdentityStorageReady = !identity.error;
    brokerConnectionsStorageReady = !broker.error;
    userProfilesStorageReady = !profile.error;
    for (const [name, error] of [["identity", identity.error], ["broker", broker.error], ["profile", profile.error]] as const) {
      if (error) console.error(`supabase_${name}_health_check_failed`, { code: error.code, message: error.message, details: error.details, hint: error.hint });
    }
  } catch {
    console.error("deriv_identity_health_check_failed", { reason: "admin_client_unavailable" });
  }
  return NextResponse.json({ status: "ok", tradingEnabled: false, integrations: { supabaseConfigured: Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)), supabaseProjectRef, derivIdentityStorageReady, brokerConnectionsStorageReady, userProfilesStorageReady, derivOAuthConfigured: Boolean(process.env.DERIV_CLIENT_ID && process.env.DERIV_REDIRECT_URI && process.env.DERIV_TOKEN_ENCRYPTION_KEY), marketData: "browser public WebSocket; per-session status shown in dashboard" } }, { headers: { "Cache-Control": "no-store" } });
}
