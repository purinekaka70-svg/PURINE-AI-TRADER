import { NextResponse } from "next/server";
import { z } from "zod";
import { analyzeAcrossTimeframes, readUserMarketAnnotations } from "@/lib/analysis/central-engine";
import { createCentralDecision, requireConfirmedEntry } from "@/lib/analysis/decision";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchDerivMultiTimeframeData } from "@/lib/deriv/public-market";
import { centralSystemStatus } from "@/lib/analysis/system-status";
import { evaluateSetupOutcome, scanMarketStructure, type EntrySetup } from "@/lib/analysis/market-scanner";
import { readSafeJson } from "@/lib/http/safe-json";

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
  const body = await readSafeJson(request, 32 * 1024);
  if (!body.ok) return NextResponse.json({ error: body.reason === "too_large" ? "Analysis request is too large." : "Invalid JSON body." }, { status: body.reason === "too_large" ? 413 : 400 });
  const parsed = payloadSchema.safeParse(body.value);
  if (!parsed.success) return NextResponse.json({ error: "Invalid analysis request." }, { status: 400 });
  let admin;
  try { admin = createAdminClient(); } catch { return NextResponse.json({ error: "Trusted server-side Supabase credentials are required to store verified analysis." }, { status: 503 }); }
  const timeframes = [...new Set([60, 300, 900, 3600, parsed.data.timeframe])];
  let marketData: Awaited<ReturnType<typeof fetchDerivMultiTimeframeData>>;
  try { marketData = await fetchDerivMultiTimeframeData(parsed.data.symbol, timeframes); }
  catch (error) {
    const detail = error instanceof Error ? `${error.name}: ${error.message}`.replace(/\s+/g, " ").slice(0, 180) : "Unknown server-side Deriv market-data failure.";
    console.error("analysis.evaluate.deriv_market_data_failed", detail);
    return NextResponse.json({ error: `Deriv market data could not be verified. Analysis was not created. Diagnostic: ${detail}` }, { status: 502, headers: { "Cache-Control": "private, no-store" } });
  }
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
  const { analysis, timeframeAnalyses, timeframeConfirmation } = analyzeAcrossTimeframes({ ticks: marketData.ticks, candlesByTimeframe: marketData.candlesByTimeframe, primaryTimeframe: parsed.data.timeframe, contractDurationMinutes: parsed.data.durationMinutes, historicalTicks });
  const strategyVersion = "central-engine-v2";
  const [signalPerformanceResult, learningResult, riskResult, annotationResult] = await Promise.all([
    supabase.rpc("get_signal_performance", { p_market_symbol: parsed.data.symbol }),
    supabase.rpc("get_strategy_learning_performance", { p_market_symbol: parsed.data.symbol }),
    supabase.from("deriv_demo_risk_settings").select("trading_enabled,emergency_stop,max_stake,daily_loss_limit,max_open_contracts").eq("user_id", subject).maybeSingle(),
    supabase.from("chart_drawings").select("drawings").eq("user_id", subject).eq("market_symbol", parsed.data.symbol).maybeSingle(),
  ]);
  const signalPerformance = Array.isArray(signalPerformanceResult.data) ? signalPerformanceResult.data[0] : null;
  const learningRows = Array.isArray(learningResult.data) ? learningResult.data : [];
    const learned = learningRows.find((item: Record<string, unknown>) => item.market_symbol === parsed.data.symbol && item.timeframe_seconds === parsed.data.timeframe && item.strategy_version === strategyVersion) as Record<string, unknown> | undefined;
  const performanceAvailable = !signalPerformanceResult.error && !learningResult.error;
  const risk = riskResult.data;
  const userAnnotations = readUserMarketAnnotations(annotationResult.data?.drawings);
  const provisionalDecision = createCentralDecision({
    analysis,
    market: parsed.data.symbol,
    timeframeSeconds: parsed.data.timeframe,
    evaluatedAt,
    expiresAt: new Date((latest.epoch + 45) * 1000).toISOString(),
    apiVerification: "VERIFIED",
    visualVerification: "NOT_SHARED",
    timeframeConfirmation,
    userAnnotations,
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
  const marketScan = scanMarketStructure({ market: parsed.data.symbol, timeframeSeconds: parsed.data.timeframe, durationMinutes: parsed.data.durationMinutes, ticks: marketData.ticks, candles, analysis, centralDirection: provisionalDecision.direction, timeframeAligned: timeframeConfirmation.status === "ALIGNED", analyzedTimeframes: timeframes.filter(period => (marketData.candlesByTimeframe[period]?.length ?? 0) > 0), now: latest.epoch });
  const entrySetup = provisionalDecision.direction === "RISE" || provisionalDecision.direction === "FALL" ? marketScan?.setups[provisionalDecision.direction] ?? null : null;
  const decision = requireConfirmedEntry(provisionalDecision, entrySetup);
  const finalAnalysis = { ...analysis, direction: decision.direction, evidenceScore: decision.direction === "WAIT" ? 0 : analysis.evidenceScore, rejectionReasons: decision.rejectionReasons, explanation: decision.explanation };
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
    evidence_score: decision.direction === "WAIT" ? 0 : analysis.evidenceScore,
    confidence: null,
    confidence_kind: "uncalibrated",
    timeframe_seconds: parsed.data.timeframe,
    strategy_version: strategyVersion,
    risk_level: analysis.risk,
    supporting_evidence: decision.supportingEvidence,
    rejection_reasons: decision.rejectionReasons,
    invalidation_conditions: analysis.invalidation,
  };
  let { data, error } = await admin.from("ai_signals").upsert(row, { onConflict: "user_id,market_symbol,evaluated_epoch" }).select("id").maybeSingle();
  if (error && /timeframe_seconds|strategy_version|schema cache/i.test(error.message)) {
    const { timeframe_seconds: _timeframe, strategy_version: _strategy, ...legacyCompatibleRow } = row;
    ({ data, error } = await admin.from("ai_signals").upsert(legacyCompatibleRow, { onConflict: "user_id,market_symbol,evaluated_epoch" }).select("id").maybeSingle());
  }
  if (error) return NextResponse.json({ error: "Signal could not be saved. Apply the Supabase migrations and try again." }, { status: 503 });
  if (marketScan) {
    const { data: pendingScans, error: pendingError } = await admin.from("market_scans").select("id,scanned_at,rise_setup,fall_setup,setup_outcomes").eq("user_id", subject).eq("market_symbol", parsed.data.symbol).is("outcome_checked_at", null).lt("scanned_at", evaluatedAt).order("scanned_at", { ascending: true }).limit(80);
    if (pendingError) return NextResponse.json({ error: "Prior scanner outcomes could not be updated. Apply the market scanner migration and retry." }, { status: 503 });
    for (const prior of pendingScans ?? []) {
      const priorEpoch = Math.floor(new Date(prior.scanned_at).getTime() / 1000);
      const existing = prior.setup_outcomes && typeof prior.setup_outcomes === "object" ? prior.setup_outcomes as Record<string, { entryReached?: boolean; outcome?: string | null }> : {};
      const outcomes: Record<string, unknown> = { ...existing };
      let didUpdate = false;
      for (const key of ["RISE", "FALL"] as const) {
        const rawSetup = key === "RISE" ? prior.rise_setup : prior.fall_setup;
        if (!rawSetup || typeof rawSetup !== "object") continue;
        const result = evaluateSetupOutcome(rawSetup as EntrySetup, marketData.ticks, priorEpoch, existing[key]?.entryReached === true);
        if (result) { outcomes[key] = result; didUpdate = true; }
      }
      if (!didUpdate) continue;
      const riseOutcome = outcomes.RISE as { entryReached?: boolean; outcome?: string | null } | undefined;
      const fallOutcome = outcomes.FALL as { entryReached?: boolean; outcome?: string | null } | undefined;
      const completed = Boolean(riseOutcome?.outcome && fallOutcome?.outcome);
      const resolvedOutcome = riseOutcome?.outcome ?? fallOutcome?.outcome ?? null;
      const { error: updateError } = await admin.from("market_scans").update({
        setup_outcomes: outcomes,
        entry_reached: Boolean(riseOutcome?.entryReached || fallOutcome?.entryReached),
        subsequent_price: latest.quote,
        setup_outcome: resolvedOutcome,
        outcome_checked_at: completed ? evaluatedAt : null,
      }).eq("id", prior.id).eq("user_id", subject);
      if (updateError) return NextResponse.json({ error: "Verified scanner outcomes could not be saved." }, { status: 503 });
    }
    const { error: scanSaveError } = await admin.from("market_scans").insert({
      user_id: subject, market_symbol: parsed.data.symbol, market_name: parsed.data.marketName,
      timeframe_seconds: parsed.data.timeframe, duration_minutes: parsed.data.durationMinutes, scanned_at: evaluatedAt, current_price: latest.quote,
      tick_count: marketScan.tickCount, candle_count: marketScan.candleCount, analyzed_timeframes: marketScan.analyzedTimeframes,
      trend: marketScan.trend, structure: marketScan.structure, momentum: marketScan.momentum,
      approaching_level: marketScan.approachingLevel, breakout: marketScan.breakout, reversal: marketScan.reversal,
      decision_direction: decision.direction, risk_level: analysis.risk, evidence_score: decision.direction === "WAIT" ? 0 : analysis.evidenceScore, explanation: decision.explanation,
      support_levels: marketScan.support, resistance_levels: marketScan.resistance,
      rise_setup: marketScan.setups.RISE, fall_setup: marketScan.setups.FALL,
      drawings: marketScan.drawings, findings: marketScan.findings, signal_id: data?.id ?? null,
      setup_outcomes: {}, data_verified: true,
    });
    if (scanSaveError) return NextResponse.json({ error: "The verified scan could not be recorded. Apply the market scanner migration and retry." }, { status: 503 });
  }
  const riskEvents = [
    analysis.anomalyZ !== null && Math.abs(analysis.anomalyZ) >= 3 ? { eventType: "tick_return_outlier", severity: Math.abs(analysis.anomalyZ) >= 6 ? "critical" : "warning", details: { anomaly_z: Number(analysis.anomalyZ.toFixed(3)), observed_epoch: latest.epoch } } : null,
    analysis.volatilityRatio !== null && analysis.volatilityRatio >= 2.5 ? { eventType: "volatility_expansion", severity: "warning", details: { recent_to_baseline_ratio: Number(analysis.volatilityRatio.toFixed(3)), observed_epoch: latest.epoch } } : null,
  ].filter((event): event is NonNullable<typeof event> => Boolean(event));
  for (const event of riskEvents) {
    const since = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const { data: recent } = await admin.from("risk_events").select("id").eq("user_id", subject).eq("market_symbol", parsed.data.symbol).eq("event_type", event.eventType).gte("created_at", since).limit(1);
    if (!recent?.length) await admin.from("risk_events").insert({ user_id: subject, market_symbol: parsed.data.symbol, severity: event.severity, event_type: event.eventType, details: event.details });
  }
  return NextResponse.json({ analysis: finalAnalysis, decision, marketScan, systemStatus: centralSystemStatus(decision.direction === "WAIT" ? "WAITING_FOR_OPPORTUNITY" : "OPPORTUNITY_DETECTED", { market: parsed.data.symbol, detail: decision.direction === "WAIT" ? decision.explanation : "A verified directional setup passed market and timeframe checks; execution still requires risk validation." }), timeframeAnalyses: timeframeAnalyses.map(item => ({ timeframeSeconds: item.timeframeSeconds, ema9: item.analysis.emaFast, ema21: item.analysis.emaSlow, ema50: item.analysis.ema50, macd: item.analysis.macd, macdSignal: item.analysis.macdSignal, structure: item.analysis.structure })), timeframeConfirmation, signalRecorded: Boolean(data?.id), signalId: data?.id ?? null }, { headers: { "Cache-Control": "private, no-store" } });
}
