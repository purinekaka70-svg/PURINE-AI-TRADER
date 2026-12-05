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
  let query = supabase.from("ai_signals").select("id,market_symbol,market_name,direction,evaluated_at,evaluated_epoch,entry_price,evidence_score,confidence,confidence_kind,risk_level,supporting_evidence,rejection_reasons,invalidation_conditions,outcome,outcome_recorded_at").order("evaluated_at", { ascending: false }).limit(50);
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
  return NextResponse.json({ signals, riskEvents: riskEvents ?? [], performance: { resolvedDirectionalSignals: resolved, correctDirectionalSignals: correct, directionalHitRate: resolved ? correct / resolved : null }, measuredFrom: "10 subsequent observed ticks; directional accuracy, not profit or trade win rate." }, { headers: { "Cache-Control": "private, no-store" } });
}
