import { NextResponse } from "next/server";
import { z } from "zod";
import { analyzeAcrossTimeframes } from "@/lib/analysis/central-engine";
import { createCentralDecision } from "@/lib/analysis/decision";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchDerivMultiTimeframeData } from "@/lib/deriv/public-market";
import { centralSystemStatus } from "@/lib/analysis/system-status";

export const dynamic = "force-dynamic";
const payloadSchema = z.object({
  symbol: z.string().regex(/^\w{2,30}$/),
  marketName: z.string().trim().min(1).max(100),
  timeframe: z.number().int().refine(value => [60, 300, 900, 1800, 3600].includes(value)).default(60),
  durationMinutes: z.number().int().refine(value => [1, 2, 5, 10, 15].includes(value)).default(1),
  ticks: z.array(z.object({ quote: z.number().finite().positive(), epoch: z.number().int().positive() })).max(120).optional(),
  candles: z.array(z.object({ epoch: z.number().int().positive(), open: z.number().finite().positive(), high: z.number().finite().positive(), low: z.number().finite().positive(), close: z.number().finite().positive() })).max(120).optional(),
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
  if (!parsed.success) return NextResponse.json({ error: "Invalid analysis request." }, { status: 400 });
  let admin;
  try { admin = createAdminClient(); } catch { return NextResponse.json({ error: "Trusted server-side Supabase credentials are required to store verified analysis." }, { status: 503 }); }
  const timeframes = [...new Set([60, 300, 900, 3600, parsed.data.timeframe])];
  let marketData: Awaited<ReturnType<typeof fetchDerivMultiTimeframeData>>;
  try { marketData = await fetchDerivMultiTimeframeData(parsed.data.symbol, timeframes); }
  catch { return NextResponse.json({ error: "Deriv market data could not be verified. Analysis was not created." }, { status: 502 }); }
  const now = Math.floor(Date.now() / 1000);
  const candles = marketData.candlesByTimeframe[parsed.data.timeframe] ?? [];
  if (marketData.ticks.length < 40 || candles.length < 30) return NextResponse.json({ error: "Deriv has not provided enough current tick and candle history for analysis." }, { status: 422 });
  const latest = marketData.ticks.at(-1)!;
  const latestCandle = candles.at(-1)!;
  if (now - latest.epoch > 30 || latest.epoch > now + 5 || now - latestCandle.epoch > parsed.data.timeframe * 2 + 60 || latestCandle.epoch > now + 5) return NextResponse.json({ error: "Deriv market data is stale. Wait for a current quote and candle before analysis." }, { status: 422 });
  const evaluatedAt = new Date(latest.epoch * 1000).toISOString();
  const tickRows = marketData.ticks.map(tick => ({ user_id: subject, market_symbol: parsed.data.symbol, observed_at: new Date(tick.epoch * 1000).toISOString(), price: tick.quote, source: "deriv_server_verified" }));
  const { error: tickSaveError } = await admin.from("market_snapshots").upsert(tickRows, { onConflict: "user_id,market_symbol,observed_at,price" });
  if (tickSaveError) return NextResponse.json({ error: "Verified Deriv observations could not be stored." }, { status: 503 });
  const { error: entrySaveError } = await admin.from("market_snapshots").upsert({ user_id: subject, market_symbol: parsed.data.symbol, observed_at: evaluatedAt, price: latest.quote, source: "deriv_server_verified" }, { onConflict: "user_id,market_symbol,observed_at,price" });
  if (entrySaveError) return NextResponse.json({ error: "The signal entry observation could not be saved." }, { status: 503 });
  const { data: entryObservation, error: entryLookupError } = await admin.from("market_snapshots").select("observation_seq").eq("user_id", subject).eq("market_symbol", parsed.data.symbol).eq("observed_at", evaluatedAt).eq("price", latest.quote).eq("source", "deriv_server_verified").order("observation_seq", { ascending: true }).limit(1).maybeSingle();
  if (entryLookupError || entryObservation?.observation_seq == null) return NextResponse.json({ error: "The signal entry observation could not be verified." }, { status: 503 });
  const candlesToStore = Object.entries(marketData.candlesByTimeframe).flatMap(([timeframe, series]) => series.map(c => ({ user_id: subject, market_symbol: parsed.data.symbol, timeframe_seconds: Number(timeframe), candle_epoch: c.epoch, open: c.open, high: c.high, low: c.low, close: c.close, data_verified: true })));
  const { error: candleSaveError } = await admin.from("market_candles").upsert(candlesToStore, { onConflict: "user_id,market_symbol,timeframe_seconds,candle_epoch" });
  if (candleSaveError) return NextResponse.json({ error: "Verified Deriv candles could not be stored." }, { status: 503 });
  const historyLookups = await Promise.all([3600, 86400].map(age => admin.from("market_snapshots").select("price,observed_at").eq("user_id", subject).eq("market_symbol", parsed.data.symbol).eq("source", "deriv_server_verified").lte("observed_at", new Date((latest.epoch - age) * 1000).toISOString()).order("observed_at", { ascending: false }).order("observation_seq", { ascending: false }).limit(1).maybeSingle()));
  const historicalTicks = historyLookups.flatMap(result => result.data ? [{ quote: Number(result.data.price), epoch: Math.floor(new Date(result.data.observed_at).getTime() / 1000) }] : []);
  historicalTicks.push(latest);
  const { analysis, timeframeAnalyses, timeframeConfirmation } = analyzeAcrossTimeframes({ ticks: marketData.ticks, candlesByTimeframe: marketData.candlesByTimeframe, primaryTimeframe: parsed.data.timeframe, historicalTicks });
  const strategyVersion = "central-engine-v2";
  const [signalPerformanceResult, learningResult, riskResult] = await Promise.all([
    supabase.rpc("get_signal_performance", { p_market_symbol: parsed.data.symbol }),
    supabase.rpc("get_strategy_learning_performance", { p_market_symbol: parsed.data.symbol }),
    supabase.from("deriv_demo_risk_settings").select("trading_enabled,emergency_stop,max_stake,daily_loss_limit,max_open_contracts").eq("user_id", subject).maybeSingle(),
  ]);
  const signalPerformance = Array.isArray(signalPerformanceResult.data) ? signalPerformanceResult.data[0] : null;
  const learningRows = Array.isArray(learningResult.data) ? learningResult.data : [];
    const learned = learningRows.find((item: Record<string, unknown>) => item.market_symbol === parsed.data.symbol && item.timeframe_seconds === parsed.data.timeframe && item.strategy_version === strategyVersion) as Record<string, unknown> | undefined;
  const performanceAvailable = !signalPerformanceResult.error && !learningResult.error;
  const risk = riskResult.data;
  const decision = createCentralDecision({
    analysis,
    market: parsed.data.symbol,
    timeframeSeconds: parsed.data.timeframe,
    evaluatedAt,
    expiresAt: new Date((latest.epoch + 45) * 1000).toISOString(),
    apiVerification: "VERIFIED",
    visualVerification: "NOT_SHARED",
    timeframeConfirmation,
    performance: {
      availability: performanceAvailable ? "VERIFIED" : "UNKNOWN",
      resolvedDirectionalSignals: Number(signalPerformance?.resolved_directional_signals ?? 0),
      correctDirectionalSignals: Number(signalPerformance?.correct_directional_signals ?? 0),
      directionalHitRate: Number(signalPerformance?.resolved_directional_signals ?? 0) > 0 ? Number(signalPerformance?.correct_directional_signals ?? 0) / Number(signalPerformance?.resolved_directional_signals) : null,
      verifiedDemoContracts: learned ? Number(learned.verified_demo_contracts ?? 0) : undefined,
      realizedDemoProfitLoss: learned ? Number(learned.realized_demo_profit_loss ?? 0) : null,
      confidenceCalibrationAvailable: false,
    },
    risk: {
      level: analysis.risk,
      tradingEnabled: risk ? Boolean(risk.trading_enabled) : null,
      emergencyStop: risk ? Boolean(risk.emergency_stop) : null,
      maxStake: risk ? Number(risk.max_stake) : null,
      dailyLossLimit: risk ? Number(risk.daily_loss_limit) : null,
      maxOpenContracts: risk ? Number(risk.max_open_contracts) : null,
      sessionLimits: "ENFORCED_BY_DERIV_DEMO_RISK_ENGINE",
    },
  });
  const row = {
    user_id: subject,
    market_symbol: parsed.data.symbol,
    market_name: parsed.data.marketName,
    direction: decision.direction,
    evaluated_at: evaluatedAt,
    evaluated_epoch: latest.epoch,
    entry_observation_seq: entryObservation.observation_seq,
    entry_price: latest.quote,
    outcome_target_ticks: 10,
    duration_minutes: parsed.data.durationMinutes,
    outcome_horizon_seconds: parsed.data.durationMinutes * 60,
    data_verified: true,
    evidence_score: analysis.evidenceScore,
    confidence: null,
    confidence_kind: "uncalibrated",
    timeframe_seconds: parsed.data.timeframe,
    strategy_version: strategyVersion,
    risk_level: analysis.risk,
    supporting_evidence: analysis.evidence,
    rejection_reasons: analysis.rejectionReasons,
    invalidation_conditions: analysis.invalidation,
  };
  let { data, error } = await admin.from("ai_signals").upsert(row, { onConflict: "user_id,market_symbol,evaluated_epoch" }).select("id").maybeSingle();
  if (error && /timeframe_seconds|strategy_version|schema cache/i.test(error.message)) {
    const { timeframe_seconds: _timeframe, strategy_version: _strategy, ...legacyCompatibleRow } = row;
    ({ data, error } = await admin.from("ai_signals").upsert(legacyCompatibleRow, { onConflict: "user_id,market_symbol,evaluated_epoch" }).select("id").maybeSingle());
  }
  if (error) return NextResponse.json({ error: "Signal could not be saved. Apply the Supabase migrations and try again." }, { status: 503 });
  const riskEvents = [
    analysis.anomalyZ !== null && Math.abs(analysis.anomalyZ) >= 3 ? { eventType: "tick_return_outlier", severity: Math.abs(analysis.anomalyZ) >= 6 ? "critical" : "warning", details: { anomaly_z: Number(analysis.anomalyZ.toFixed(3)), observed_epoch: latest.epoch } } : null,
    analysis.volatilityRatio !== null && analysis.volatilityRatio >= 2.5 ? { eventType: "volatility_expansion", severity: "warning", details: { recent_to_baseline_ratio: Number(analysis.volatilityRatio.toFixed(3)), observed_epoch: latest.epoch } } : null,
  ].filter((event): event is NonNullable<typeof event> => Boolean(event));
  for (const event of riskEvents) {
    const since = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const { data: recent } = await admin.from("risk_events").select("id").eq("user_id", subject).eq("market_symbol", parsed.data.symbol).eq("event_type", event.eventType).gte("created_at", since).limit(1);
    if (!recent?.length) await admin.from("risk_events").insert({ user_id: subject, market_symbol: parsed.data.symbol, severity: event.severity, event_type: event.eventType, details: event.details });
  }
  return NextResponse.json({ analysis, decision, systemStatus: centralSystemStatus(decision.direction === "WAIT" ? "WAITING_FOR_OPPORTUNITY" : "OPPORTUNITY_DETECTED", { market: parsed.data.symbol, detail: decision.direction === "WAIT" ? decision.explanation : "A verified directional setup passed market and timeframe checks; execution still requires risk validation." }), timeframeAnalyses: timeframeAnalyses.map(item => ({ timeframeSeconds: item.timeframeSeconds, ema9: item.analysis.emaFast, ema21: item.analysis.emaSlow, ema50: item.analysis.ema50, macd: item.analysis.macd, macdSignal: item.analysis.macdSignal, structure: item.analysis.structure })), timeframeConfirmation, signalRecorded: Boolean(data?.id), signalId: data?.id ?? null }, { headers: { "Cache-Control": "private, no-store" } });
}
