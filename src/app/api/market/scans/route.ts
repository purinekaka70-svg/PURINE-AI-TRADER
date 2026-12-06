import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const symbol = z.string().regex(/^[A-Za-z0-9_]{2,30}$/).safeParse(new URL(request.url).searchParams.get("symbol"));
  if (!symbol.success) return NextResponse.json({ error: "Invalid market symbol." }, { status: 400 });
  const duration = z.coerce.number().int().refine(value => [1, 2, 5, 10, 15].includes(value)).safeParse(new URL(request.url).searchParams.get("duration"));
  if (!duration.success) return NextResponse.json({ error: "Invalid contract duration." }, { status: 400 });
  const timeframe = z.coerce.number().int().refine(value => [60, 300, 900, 1800, 3600].includes(value)).safeParse(new URL(request.url).searchParams.get("timeframe"));
  if (!timeframe.success) return NextResponse.json({ error: "Invalid chart timeframe." }, { status: 400 });
  const supabase = await createClient();
  const { data: claims, error: authError } = await supabase.auth.getClaims();
  const userId = claims?.claims?.sub;
  if (authError || !userId) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const { data, error } = await supabase.from("market_scans").select("market_symbol,market_name,timeframe_seconds,duration_minutes,scanned_at,current_price,tick_count,candle_count,analyzed_timeframes,trend,structure,momentum,approaching_level,breakout,reversal,support_levels,resistance_levels,decision_direction,risk_level,evidence_score,explanation,rise_setup,fall_setup,drawings,findings,data_verified,signal_id").eq("user_id", userId).eq("market_symbol", symbol.data).eq("timeframe_seconds", timeframe.data).eq("duration_minutes", duration.data).eq("data_verified", true).order("scanned_at", { ascending: false }).limit(1).maybeSingle();
  if (error) return NextResponse.json({ error: "Saved market scan is unavailable. Apply the market scanner migration." }, { status: 503 });
  return NextResponse.json({ scan: data ?? null }, { headers: { "Cache-Control": "private, no-store" } });
}
