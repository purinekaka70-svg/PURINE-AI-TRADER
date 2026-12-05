import { NextResponse } from "next/server";

export function GET() {
  return NextResponse.json({ status: "ok", tradingEnabled: false, integrations: { supabaseConfigured: Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)), derivOAuthConfigured: Boolean(process.env.DERIV_CLIENT_ID && process.env.DERIV_REDIRECT_URI && process.env.DERIV_TOKEN_ENCRYPTION_KEY), marketData: "browser public WebSocket; per-session status shown in dashboard" } }, { headers: { "Cache-Control": "no-store" } });
}
