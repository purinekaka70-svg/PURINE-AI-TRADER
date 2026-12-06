import { NextResponse } from "next/server";
import { z } from "zod";
import { analyzeAcrossTimeframes, blockConflictingTimeframeDecision, inferShortTermBias, readUserMarketAnnotations } from "@/lib/analysis/central-engine";
import { createCentralDecision, promoteConfirmedBiasEntry, requireConfirmedEntry } from "@/lib/analysis/decision";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchDerivMultiTimeframeData } from "@/lib/deriv/public-market";
import { centralSystemStatus } from "@/lib/analysis/system-status";
import { evaluateSetupOutcome, scanMarketStructure, type EntrySetup } from "@/lib/analysis/market-scanner";
import { closedCandlesByTimeframe } from "@/lib/analysis/candle-completion";
import { readSafeJson } from "@/lib/http/safe-json";
import { estimateEmpiricalDirectionalRates } from "@/lib/analysis/rise-fall-calibration";
import { applyPersonalLearningGuard, summarizePersonalTradeFeedback } from "@/lib/analysis/personal-learning";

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
  const latest = marketData.ticks.at(-1);
  if (!latest || marketData.ticks.length < 40) return NextResponse.json({ error: "Deriv has not provided enough current tick history for analysis." }, { status: 422 });
  const completedCandlesByTimeframe = closedCandlesByTimeframe(marketData.candlesByTimeframe, latest.epoch);
  const candles = completedCandlesByTimeframe[parsed.data.timeframe] ?? [];
  if (candles.length < 30) return NextResponse.json({ error: "Deriv has not provided enough fully closed candles for analysis." }, { status: 422 });
  const latestCandle = candles.at(-1)!;
  if (now - latest.epoch > 30 || latest.epoch > now + 5 || now - latestCandle.epoch > parsed.data.timeframe * 2 + 60 || latestCandle.epoch > now + 5) return NextResponse.json({ error: "Deriv market data is stale. Wait for a current quote and candle before analysis." }, { status: 422 });
  const evaluatedAt = new Date(latest.epoch * 1000).toISOString();
  const latestStoredTick = await admin.from("market_snapshots").select("observed_at").eq("user_id", subject).eq("market_symbol", parsed.data.symbol).eq("source", "deriv_server_verified").order("observed_at", { ascending: false }).limit(1).maybeSingle();
  if (latestStoredTick.error) return NextResponse.json({ error: "Verified Deriv observation history could not be checked." }, { status: 503 });
  const storedThroughEpoch = latestStoredTick.data ? Math.floor(new Date(latestStoredTick.data.observed_at).getTime() / 1000) : 0;
  const tickRows = marketData.ticks.filter(tick => tick.epoch > storedThroughEpoch).map(tick => ({ user_id: subject, market_symbol: parsed.data.symbol, observed_at: new Date(tick.epoch * 1000).toISOString(), price: tick.quote, source: "deriv_server_verified" }));
  const { error: tickSaveError } = tickRows.length ? await admin.from("market_snapshots").upsert(tickRows, { onConflict: "user_id,market_symbol,observed_at,price" }) : { error: null };
  if (tickSaveError) return NextResponse.json({ error: "Verified Deriv observations could not be stored." }, { status: 503 });
  const { error: entrySaveError } = await admin.from("market_snapshots").upsert({ user_id: subject, market_symbol: parsed.data.symbol, observed_at: evaluatedAt, price: latest.quote, source: "deriv_server_verified" }, { onConflict: "user_id,market_symbol,observed_at,price" });
  if (entrySaveError) return NextResponse.json({ error: "The signal entry observation could not be saved." }, { status: 503 });
  const { data: entryObservation, error: entryLookupError } = await admin.from("market_snapshots").select("observation_seq").eq("user_id", subject).eq("market_symbol", parsed.data.symbol).eq("observed_at", evaluatedAt).eq("price", latest.quote).eq("source", "deriv_server_verified").order("observation_seq", { ascending: true }).limit(1).maybeSingle();
  if (entryLookupError || entryObservation?.observation_seq == null) return NextResponse.json({ error: "The signal entry observation could not be verified." }, { status: 503 });
  const candleWatermarks = await Promise.all(Object.keys(completedCandlesByTimeframe).map(async timeframe => {
    const result = await admin.from("market_candles").select("candle_epoch").eq("user_id", subject).eq("market_symbol", parsed.data.symbol).eq("timeframe_seconds", Number(timeframe)).order("candle_epoch", { ascending: false }).limit(1).maybeSingle();
    return { timeframe: Number(timeframe), epoch: result.data?.candle_epoch ? Number(result.data.candle_epoch) : 0, error: result.error };
  }));
  if (candleWatermarks.some(item => item.error)) return NextResponse.json({ error: "Verified candle history could not be checked." }, { status: 503 });
  const latestStoredCandle = new Map(candleWatermarks.map(item => [item.timeframe, item.epoch]));
  const candlesToStore = Object.entries(completedCandlesByTimeframe).flatMap(([timeframe, series]) => series.filter(c => c.epoch > (latestStoredCandle.get(Number(timeframe)) ?? 0)).map(c => ({ user_id: subject, market_symbol: parsed.data.symbol, timeframe_seconds: Number(timeframe), candle_epoch: c.epoch, open: c.open, high: c.high, low: c.low, close: c.close, data_verified: true })));
  const { error: candleSaveError } = candlesToStore.length ? await admin.from("market_candles").upsert(candlesToStore, { onConflict: "user_id,market_symbol,timeframe_seconds,candle_epoch" }) : { error: null };
  if (candleSaveError) return NextResponse.json({ error: "Verified Deriv candles could not be stored." }, { status: 503 });
  const historyLookups = await Promise.all([3600, 86400].map(age => admin.from("market_snapshots").select("price,observed_at").eq("user_id", subject).eq("market_symbol", parsed.data.symbol).eq("source", "deriv_server_verified").lte("observed_at", new Date((latest.epoch - age) * 1000).toISOString()).order("observed_at", { ascending: false }).order("observation_seq", { ascending: false }).limit(1).maybeSingle()));
  const historicalTicks = historyLookups.flatMap(result => result.data ? [{ quote: Number(result.data.price), epoch: Math.floor(new Date(result.data.observed_at).getTime() / 1000) }] : []);
  historicalTicks.push(latest);
  const acrossTimeframes = analyzeAcrossTimeframes({ ticks: marketData.ticks, candlesByTimeframe: completedCandlesByTimeframe, primaryTimeframe: parsed.data.timeframe, contractDurationMinutes: parsed.data.durationMinutes, historicalTicks, asOfEpoch: latest.epoch });
  const { analysis, timeframeAnalyses, timeframeConfirmation } = acrossTimeframes;
  const strategyVersion = "central-engine-v3-entry-confirmation";
  const durations = [1, 2, 5, 10, 15] as const;
  const [signalPerformanceResult, learningResult, riskResult, annotationResult, personalFeedbackResult, ...calibrationResults] = await Promise.all([
    supabase.rpc("get_signal_performance", { p_market_symbol: parsed.data.symbol }),
    supabase.rpc("get_strategy_learning_performance", { p_market_symbol: parsed.data.symbol }),
    supabase.from("deriv_demo_risk_settings").select("trading_enabled,emergency_stop,max_stake,daily_loss_limit,max_open_contracts").eq("user_id", subject).maybeSingle(),
    supabase.from("chart_drawings").select("drawings").eq("user_id", subject).eq("market_symbol", parsed.data.symbol).maybeSingle(),
    supabase.from("trade_journal").select("direction,result").eq("user_id", subject).eq("market_symbol", parsed.data.symbol).eq("hypothetical", false).in("result", ["win", "loss"]).order("closed_at", { ascending: false }).limit(500),
    ...durations.map(duration => admin.from("ai_signals").select("direction,outcome,evaluated_epoch")
      .eq("user_id", subject).eq("market_symbol", parsed.data.symbol)
      .eq("timeframe_seconds", parsed.data.timeframe).eq("duration_minutes", duration)
      .eq("strategy_version", strategyVersion).eq("data_verified", true)
      .in("outcome", ["win", "loss"]).lt("evaluated_epoch", latest.epoch)
      .order("evaluated_epoch", { ascending: false }).limit(1000)),
  ]);
  const ratesByDuration = Object.fromEntries(durations.map((duration, index) => [duration, estimateEmpiricalDirectionalRates(
    (calibrationResults[index]?.data ?? []).map(item => ({ direction: item.direction as "RISE" | "FALL" | "WAIT", outcome: item.outcome as "win" | "loss" | "neutral" | null, evaluatedEpoch: Number(item.evaluated_epoch) })), duration, latest.epoch,
  )]));
  const empiricalRates = ratesByDuration[parsed.data.durationMinutes];
  const personalLearning = summarizePersonalTradeFeedback((personalFeedbackResult.data ?? []).map(item => ({ direction: item.direction as "RISE" | "FALL", result: item.result as "win" | "loss" })), !personalFeedbackResult.error);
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
  const contractForecastBias = inferShortTermBias(analysis);
  const chartAnalysis = acrossTimeframes.timeframeAnalyses.find(item => item.timeframeSeconds === parsed.data.timeframe)?.analysis ?? analysis;
  const shortTermBias = inferShortTermBias(chartAnalysis);
  const timeframeConflict = shortTermBias !== "WAIT" && contractForecastBias !== "WAIT" && shortTermBias !== contractForecastBias;
  const scanDirection = timeframeConflict ? shortTermBias : provisionalDecision.direction === "WAIT" ? contractForecastBias : provisionalDecision.direction;
  const timeframeAllowsEntry = timeframeConfirmation.status === "ALIGNED" || timeframeConfirmation.status === "NEUTRAL";
  const marketScan = scanMarketStructure({ market: parsed.data.symbol, timeframeSeconds: parsed.data.timeframe, forecastTimeframeSeconds: acrossTimeframes.forecastTimeframeSeconds, durationMinutes: parsed.data.durationMinutes, ticks: marketData.ticks, candles, analysis, centralDirection: scanDirection, timeframeAligned: timeframeConfirmation.status === "ALIGNED", timeframeAllowsEntry, analyzedTimeframes: timeframes.filter(period => (completedCandlesByTimeframe[period]?.length ?? 0) > 0), now: latest.epoch });
  const durationOutlook = [1, 2, 5, 10, 15].map(durationMinutes => {
    const evaluated = analyzeAcrossTimeframes({ ticks: marketData.ticks, candlesByTimeframe: completedCandlesByTimeframe, primaryTimeframe: parsed.data.timeframe, contractDurationMinutes: durationMinutes, historicalTicks, asOfEpoch: latest.epoch });
    const contractBias = inferShortTermBias(evaluated.analysis);
    const chartAnalysis = evaluated.timeframeAnalyses.find(item => item.timeframeSeconds === parsed.data.timeframe)?.analysis ?? evaluated.analysis;
    const chartBias = inferShortTermBias(chartAnalysis);
    const directionConflict = chartBias !== "WAIT" && contractBias !== "WAIT" && chartBias !== contractBias;
    const bias = directionConflict ? chartBias : contractBias;
    const allowsEntry = evaluated.timeframeConfirmation.status === "ALIGNED" || evaluated.timeframeConfirmation.status === "NEUTRAL";
    const scan = scanMarketStructure({ market: parsed.data.symbol, timeframeSeconds: parsed.data.timeframe, forecastTimeframeSeconds: evaluated.forecastTimeframeSeconds, durationMinutes, ticks: marketData.ticks, candles, analysis: evaluated.analysis, centralDirection: bias, timeframeAligned: evaluated.timeframeConfirmation.status === "ALIGNED", timeframeAllowsEntry: allowsEntry, analyzedTimeframes: timeframes.filter(period => (completedCandlesByTimeframe[period]?.length ?? 0) > 0), now: latest.epoch });
    const setup = bias === "RISE" || bias === "FALL" ? scan?.setups[bias] ?? null : null;
    const rate = contractBias === "RISE" || contractBias === "FALL" ? ratesByDuration[durationMinutes][contractBias] : null;
    const entryConfirmed = !directionConflict && setup?.status === "CONFIRMED" && allowsEntry && !["high", "unassessed"].includes(evaluated.analysis.risk);
    return { durationMinutes, direction: entryConfirmed ? bias : "WAIT", entryStatus: directionConflict ? "TIMEFRAME_CONFLICT" : setup?.status ?? "WAIT", empiricalRate: rate };
  });
  const recommendedDuration = durationOutlook.filter(item => item.direction !== "WAIT" && item.empiricalRate?.calibrated && item.empiricalRate.lowerBound95 !== null)
    .sort((a, b) => (b.empiricalRate?.lowerBound95 ?? 0) - (a.empiricalRate?.lowerBound95 ?? 0))[0] ?? null;
  const entrySetup = scanDirection === "RISE" || scanDirection === "FALL" ? marketScan?.setups[scanDirection] ?? null : null;
  const biasConfirmed = promoteConfirmedBiasEntry(provisionalDecision, shortTermBias, entrySetup);
  const confirmedDecision = requireConfirmedEntry(biasConfirmed, biasConfirmed.direction === "RISE" || biasConfirmed.direction === "FALL" ? marketScan?.setups[biasConfirmed.direction] ?? null : null);
  const timeframeGuardedDecision = blockConflictingTimeframeDecision({ decision: confirmedDecision, chartBias: shortTermBias, contractBias: contractForecastBias, chartTimeframeSeconds: parsed.data.timeframe, forecastTimeframeSeconds: acrossTimeframes.forecastTimeframeSeconds });
  const decision = applyPersonalLearningGuard(timeframeGuardedDecision, personalLearning);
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
    confidence: decision.direction === "RISE" || decision.direction === "FALL" ? empiricalRates[decision.direction].probability : null,
    confidence_kind: decision.direction !== "WAIT" && empiricalRates[decision.direction].calibrated ? "statistical" : "uncalibrated",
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
  return NextResponse.json({ analysis: finalAnalysis, decision, shortTermBias, contractForecastBias, chartTimeframeBias: shortTermBias, marketScan, personalLearning, empiricalDirectionalRates: { durationMinutes: parsed.data.durationMinutes, timeframeSeconds: parsed.data.timeframe, method: "non-overlapping matured outcomes for this user, market, timeframe, duration, and strategy", minimumSamplesPerDirection: 30, RISE: empiricalRates.RISE, FALL: empiricalRates.FALL }, durationOutlook: { recommendation: recommendedDuration ? { durationMinutes: recommendedDuration.durationMinutes, direction: recommendedDuration.direction, conservativeHistoricalRate: recommendedDuration.empiricalRate?.lowerBound95, sampleCount: recommendedDuration.empiricalRate?.samples, note: "Strongest calibrated history among current confirmed entries; verify the live quote expected value before purchase." } : null, candidates: durationOutlook }, systemStatus: centralSystemStatus(decision.direction === "WAIT" ? "WAITING_FOR_OPPORTUNITY" : "OPPORTUNITY_DETECTED", { market: parsed.data.symbol, detail: decision.direction === "WAIT" ? decision.explanation : "A verified directional setup passed market and timeframe checks; execution still requires risk validation." }), timeframeAnalyses: timeframeAnalyses.map(item => ({ timeframeSeconds: item.timeframeSeconds, ema9: item.analysis.emaFast, ema21: item.analysis.emaSlow, ema50: item.analysis.ema50, macd: item.analysis.macd, macdSignal: item.analysis.macdSignal, structure: item.analysis.structure })), timeframeConfirmation, signalRecorded: Boolean(data?.id), signalId: data?.id ?? null }, { headers: { "Cache-Control": "private, no-store" } });
}
