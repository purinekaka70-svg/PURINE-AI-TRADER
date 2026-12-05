import { NextResponse } from "next/server";
import { z } from "zod";
import { analyzeTicks } from "@/lib/analysis/engine";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
const payloadSchema = z.object({
  symbol: z.string().regex(/^\w{2,30}$/),
  marketName: z.string().trim().min(1).max(100),
  ticks: z.array(z.object({ quote: z.number().finite().positive(), epoch: z.number().int().positive() })).min(40).max(120),
});

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  const supabase = await createClient();
  const { data: claimsData, error: authError } = await supabase.auth.getClaims();
  const subject = claimsData?.claims?.sub;
  if (authError || !subject) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  let raw: unknown;
  try { raw = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 }); }
  const parsed = payloadSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "At least 40 valid ticks are required for analysis." }, { status: 400 });
  const now = Math.floor(Date.now() / 1000);
  if (parsed.data.ticks.some(tick => tick.epoch > now + 60 || tick.epoch < now - 7 * 86400)) return NextResponse.json({ error: "Tick timestamps are outside the accepted range." }, { status: 400 });
  if (parsed.data.ticks.some((tick, index, ticks) => index > 0 && tick.epoch < ticks[index - 1].epoch)) return NextResponse.json({ error: "Tick timestamps must be ordered oldest to newest." }, { status: 400 });
  const latest = parsed.data.ticks.at(-1)!;
  const analysis = analyzeTicks(parsed.data.ticks.map(tick => tick.quote));
  const row = {
    user_id: subject,
    market_symbol: parsed.data.symbol,
    market_name: parsed.data.marketName,
    direction: analysis.direction,
    evaluated_at: new Date(latest.epoch * 1000).toISOString(),
    evaluated_epoch: latest.epoch,
    entry_price: latest.quote,
    outcome_target_ticks: 10,
    evidence_score: analysis.evidenceScore,
    confidence: null,
    confidence_kind: "none",
    risk_level: analysis.risk,
    supporting_evidence: analysis.evidence,
    rejection_reasons: analysis.rejectionReasons,
    invalidation_conditions: analysis.invalidation,
  };
  const { data, error } = await supabase.from("ai_signals").upsert(row, { onConflict: "user_id,market_symbol,evaluated_epoch", ignoreDuplicates: true }).select("id").maybeSingle();
  if (error) return NextResponse.json({ error: "Signal could not be saved. Apply the Supabase migrations and try again." }, { status: 503 });
  const riskEvents = [
    analysis.anomalyZ !== null && Math.abs(analysis.anomalyZ) >= 3 ? { eventType: "tick_return_outlier", severity: Math.abs(analysis.anomalyZ) >= 6 ? "critical" : "warning", details: { anomaly_z: Number(analysis.anomalyZ.toFixed(3)), observed_epoch: latest.epoch } } : null,
    analysis.volatilityRatio !== null && analysis.volatilityRatio >= 2.5 ? { eventType: "volatility_expansion", severity: "warning", details: { recent_to_baseline_ratio: Number(analysis.volatilityRatio.toFixed(3)), observed_epoch: latest.epoch } } : null,
  ].filter((event): event is NonNullable<typeof event> => Boolean(event));
  for (const event of riskEvents) {
    const since = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const { data: recent } = await supabase.from("risk_events").select("id").eq("user_id", subject).eq("market_symbol", parsed.data.symbol).eq("event_type", event.eventType).gte("created_at", since).limit(1);
    if (!recent?.length) await supabase.from("risk_events").insert({ user_id: subject, market_symbol: parsed.data.symbol, severity: event.severity, event_type: event.eventType, details: event.details });
  }
  return NextResponse.json({ analysis, signalRecorded: Boolean(data?.id), signalId: data?.id ?? null }, { headers: { "Cache-Control": "private, no-store" } });
}
