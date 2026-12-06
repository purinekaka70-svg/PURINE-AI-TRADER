import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const supabase = await createClient();
  const { data: claimsData, error: authError } = await supabase.auth.getClaims();
  const subject = claimsData?.claims?.sub;
  if (authError || !subject) return NextResponse.json({ error: "Sign in required." }, { status: 401, headers: { "Cache-Control": "private, no-store" } });
  const url = new URL(request.url);
  const symbol = url.searchParams.get("symbol");
  let query = supabase.from("ai_signals").select("id,market_symbol,market_name,direction,evaluated_at,evaluated_epoch,entry_price,entry_observation_seq,evidence_score,confidence,confidence_kind,risk_level,supporting_evidence,rejection_reasons,invalidation_conditions,outcome,outcome_recorded_at,duration_minutes,timeframe_seconds,outcome_horizon_seconds").eq("data_verified", true).order("evaluated_at", { ascending: false }).limit(50);
  if (symbol && /^\w{2,30}$/.test(symbol)) query = query.eq("market_symbol", symbol);
  const [historyResult, performanceResult] = await Promise.all([
    query,
    supabase.rpc("get_signal_performance", { p_market_symbol: symbol && /^\w{2,30}$/.test(symbol) ? symbol : null }),
  ]);
  const { data, error } = historyResult;
  if (error) return NextResponse.json({ error: "Signal history is unavailable." }, { status: 503, headers: { "Cache-Control": "private, no-store" } });
  const signals = data ?? [];
  if (performanceResult.error) return NextResponse.json({ error: "Signal performance is unavailable. Apply the latest Supabase migration." }, { status: 503, headers: { "Cache-Control": "private, no-store" } });
  const aggregate = Array.isArray(performanceResult.data) ? performanceResult.data[0] : null;
  const resolved = Number(aggregate?.resolved_directional_signals ?? 0);
  const correct = Number(aggregate?.correct_directional_signals ?? 0);
  let riskQuery = supabase.from("risk_events").select("id,market_symbol,severity,event_type,details,created_at").order("created_at", { ascending: false }).limit(5);
  if (symbol && /^\w{2,30}$/.test(symbol)) riskQuery = riskQuery.eq("market_symbol", symbol);
  const { data: riskEvents } = await riskQuery;
  let historicalTicks: { quote: number; epoch: number }[] = [];
  if (symbol && /^\w{2,30}$/.test(symbol)) {
    const now = Math.floor(Date.now() / 1000);
    const [hour, day] = await Promise.all([3600, 86400].map(age => supabase.from("market_snapshots").select("price,observed_at").eq("user_id", subject).eq("market_symbol", symbol).eq("source", "deriv_server_verified").lte("observed_at", new Date((now - age) * 1000).toISOString()).order("observed_at", { ascending: false }).order("observation_seq", { ascending: false }).limit(1).maybeSingle()));
    const { data: latestTick } = await supabase.from("market_snapshots").select("price,observed_at").eq("user_id", subject).eq("market_symbol", symbol).eq("source", "deriv_server_verified").order("observation_seq", { ascending: false }).limit(1).maybeSingle();
    historicalTicks = [hour.data, day.data, latestTick].flatMap(tick => tick ? [{ quote: Number(tick.price), epoch: Math.floor(new Date(tick.observed_at).getTime() / 1000) }] : []);
  }
  return NextResponse.json({ signals, riskEvents: riskEvents ?? [], historicalTicks, performance: { resolvedDirectionalSignals: resolved, correctDirectionalSignals: correct, directionalHitRate: resolved ? correct / resolved : null }, measuredFrom: "10 subsequent observed ticks; directional accuracy, not profit or trade win rate." }, { headers: { "Cache-Control": "private, no-store" } });
}
