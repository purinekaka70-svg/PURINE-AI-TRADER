import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { readSafeJson } from "@/lib/http/safe-json";

export const dynamic = "force-dynamic";
const schema = z.object({
  trading_enabled: z.boolean(), emergency_stop: z.boolean(),
  max_stake: z.number().finite().min(0.35).max(100000),
  daily_loss_limit: z.number().finite().min(0.35).max(1000000),
  max_drawdown: z.number().finite().min(0.35).max(1000000),
  max_consecutive_losses: z.number().int().min(1).max(20),
  max_open_contracts: z.number().int().min(1).max(5),
  max_daily_trades: z.number().int().min(1).max(100),
  cooldown_seconds: z.number().int().min(0).max(86400),
});

export async function GET() {
  const supabase = await createClient();
  const { data: claims, error: authError } = await supabase.auth.getClaims();
  const userId = claims?.claims?.sub;
  if (authError || !userId) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const { data, error } = await supabase.from("deriv_demo_risk_settings").select("trading_enabled,emergency_stop,max_stake,daily_loss_limit,max_drawdown,max_consecutive_losses,max_open_contracts,max_daily_trades,cooldown_seconds").eq("user_id", userId).maybeSingle();
  if (error) return NextResponse.json({ error: "Demo risk settings are unavailable. Apply the demo contracts migration." }, { status: 503 });
  return NextResponse.json({ settings: data ?? { trading_enabled: false, emergency_stop: true, max_stake: 2, daily_loss_limit: 20, max_drawdown: 50, max_consecutive_losses: 3, max_open_contracts: 1, max_daily_trades: 10, cooldown_seconds: 300 } }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function PUT(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  const supabase = await createClient();
  const { data: claims, error: authError } = await supabase.auth.getClaims();
  const userId = claims?.claims?.sub;
  if (authError || !userId) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const body = await readSafeJson(request, 8 * 1024);
  if (!body.ok) return NextResponse.json({ error: body.reason === "too_large" ? "Risk settings request is too large." : "Invalid JSON body." }, { status: body.reason === "too_large" ? 413 : 400 });
  const parsed = schema.safeParse(body.value);
  if (!parsed.success) return NextResponse.json({ error: "Demo risk values are outside their permitted ranges." }, { status: 400 });
  if (parsed.data.trading_enabled || !parsed.data.emergency_stop) {
    const { data: accounts, error } = await supabase.from("broker_connections").select("account_type").eq("user_id", userId).eq("broker", "deriv").eq("connection_status", "connected").limit(20);
    const hasDemo = accounts?.some(account => ["demo", "virtual"].includes(String(account.account_type ?? "").toLowerCase()));
    if (error || !hasDemo) return NextResponse.json({ error: "Connect and verify a Deriv Demo Options account before enabling demo execution." }, { status: 409 });
  }
  const { error } = await supabase.from("deriv_demo_risk_settings").upsert({ user_id: userId, ...parsed.data, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (error) return NextResponse.json({ error: "Demo risk settings could not be saved." }, { status: 503 });
  return NextResponse.json({ saved: true, settings: parsed.data }, { headers: { "Cache-Control": "private, no-store" } });
}
