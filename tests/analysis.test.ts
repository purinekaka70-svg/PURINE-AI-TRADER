import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { analyzeMarketData, type CandleObservation, type TickObservation } from "../src/lib/analysis/engine.ts";
import { analyzeAcrossTimeframes, inferShortTermBias } from "../src/lib/analysis/central-engine.ts";
import { closedCandlesByTimeframe } from "../src/lib/analysis/candle-completion.ts";
import { runWalkForwardBacktest } from "../src/lib/analysis/backtest.ts";
import { createCentralDecision, promoteConfirmedBiasEntry, requireConfirmedEntry } from "../src/lib/analysis/decision.ts";
import { authorizeTradeDirection } from "../src/lib/analysis/trade-authorization.ts";
import { verifyVisualMarket } from "../src/lib/analysis/visual-verification.ts";
import { DRAWING_GROUPS, DRAWING_LABELS, DRAWING_TOOLS, drawingPointCount, type ChartDrawing, type DrawingTool } from "../src/lib/chart/drawings.ts";
import { readUserMarketAnnotations } from "../src/lib/chart/drawings.ts";
import { ChartDrawingPrimitive } from "../src/components/dashboard/chart-drawing-primitive.ts";
import { evaluateSetupOutcome, scanMarketStructure } from "../src/lib/analysis/market-scanner.ts";
import { estimateEmpiricalDirectionalRates, evaluateFixedPayoutExpectedValue } from "../src/lib/analysis/rise-fall-calibration.ts";
import { analyzeMarketStructure } from "../src/lib/analysis/market-structure.ts";
import { derivContractTypeForDirection } from "../src/lib/analysis/deriv-contracts.ts";
import { isDerivFlag } from "../src/lib/deriv/flags.ts";

function fixture() {
  const candles: CandleObservation[] = [];
  let price = 100;
  for (let i = 0; i < 50; i++) {
    const open = price;
    price += i % 3 === 0 ? 0.035 : 0.065;
    candles.push({ epoch: 1_700_000_000 + i * 60, open, high: price + 0.02, low: open - 0.02, close: price });
  }
  const ticks: TickObservation[] = Array.from({ length: 50 }, (_, i) => ({ quote: 110 + i * 0.001, epoch: 1_700_000_000 + i }));
  return { candles, ticks };
}

test("Deriv Rise/Fall contracts map direction to the API payout rules", () => {
  assert.equal(derivContractTypeForDirection("RISE"), "PUT");
  assert.equal(derivContractTypeForDirection("FALL"), "CALL");
  const quoteRoute = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/route.ts"), "utf8");
  const purchaseRoute = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/[id]/purchase/route.ts"), "utf8");
  const mappingMigration = readFileSync(join(process.cwd(), "supabase/migrations/20261206220000_enforce_rise_fall_contract_mapping.sql"), "utf8");
  assert.match(quoteRoute, /derivContractTypeForDirection\(signalDirection\)/);
  assert.match(purchaseRoute, /trade\.contract_type !== derivContractTypeForDirection\(trade\.direction\)/);
  assert.match(mappingMigration, /when 'RISE' then 'PUT' when 'FALL' then 'CALL'/);
  assert.match(mappingMigration, /p_contract_type is distinct from public\.deriv_rise_fall_contract_type\(v_signal\.direction\)/);
  for (const direction of ["RISE", "FALL"] as const) {
    const { ticks, candles } = fixture();
    const analysis = { ...analyzeMarketData({ ticks, candles }), direction, risk: "low" as const, rejectionReasons: [], explanation: direction };
    const decision = createCentralDecision({
      analysis, market: "R_100", timeframeSeconds: 60, evaluatedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
      apiVerification: "VERIFIED", visualVerification: "NOT_SHARED",
      contract: { stake: 1, currency: "USD", durationValue: 5, durationUnit: "m", accountMode: "DEMO" },
      performance: { availability: "UNKNOWN", resolvedDirectionalSignals: 0, correctDirectionalSignals: 0, directionalHitRate: null, confidenceCalibrationAvailable: false },
      risk: { level: "low", tradingEnabled: true, emergencyStop: false, maxStake: 2, dailyLossLimit: 20, maxOpenContracts: 1, sessionLimits: "ENFORCED_BY_DERIV_DEMO_RISK_ENGINE" },
    });
    assert.equal(decision.contractParameters?.contractType, derivContractTypeForDirection(direction));
  }
});

test("insufficient candles always produce WAIT", () => {
  const { ticks, candles } = fixture();
  const result = analyzeMarketData({ ticks, candles: candles.slice(-10) });
  assert.equal(result.direction, "WAIT");
  assert.match(result.explanation, /WAIT/);
  assert.ok(result.rejectionReasons.some(reason => reason.includes("30 valid candles")));
  assert.equal(result.evidenceScore, 0, "WAIT must not carry a directional technical score");
});

test("one decision gate enforces WAIT, direction matching, freshness, feed integrity and confirmed entry", () => {
  const safe = { entryStatus: "CONFIRMED", fresh: true, dataVerified: true, risk: "low" };
  assert.equal(authorizeTradeDirection({ ...safe, decision: "WAIT", requested: "RISE" }), false);
  assert.equal(authorizeTradeDirection({ ...safe, decision: "RISE", requested: "FALL" }), false);
  assert.equal(authorizeTradeDirection({ ...safe, decision: "RISE", requested: "RISE" }), true);
  assert.equal(authorizeTradeDirection({ ...safe, decision: "FALL", requested: "FALL" }), true);
  assert.equal(authorizeTradeDirection({ ...safe, decision: "RISE", requested: "RISE", fresh: false }), false, "expired and stale entries fail closed");
  assert.equal(authorizeTradeDirection({ ...safe, decision: "RISE", requested: "RISE", dataVerified: false }), false, "an unavailable/unverified feed cannot emit an executable signal");
  assert.equal(authorizeTradeDirection({ ...safe, decision: "RISE", requested: "RISE", entryStatus: "POTENTIAL" }), false);
  assert.equal(authorizeTradeDirection({ ...safe, decision: "RISE", requested: "RISE", risk: "high" }), false);
});

test("a market update may change WAIT to a direction only after its entry confirms", () => {
  const { ticks, candles } = fixture();
  const analysis = analyzeMarketData({ ticks, candles });
  const risk = { level: analysis.risk, tradingEnabled: true, emergencyStop: false, maxStake: 2, dailyLossLimit: 20, maxOpenContracts: 1, sessionLimits: "ENFORCED_BY_DERIV_DEMO_RISK_ENGINE" as const };
  const base = { analysis, market: "R_100", timeframeSeconds: 60, evaluatedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 40000).toISOString(), apiVerification: "VERIFIED" as const, visualVerification: "NOT_SHARED" as const, performance: { availability: "UNKNOWN" as const, resolvedDirectionalSignals: 0, correctDirectionalSignals: 0, directionalHitRate: null, confidenceCalibrationAvailable: false as const }, risk };
  const wait = createCentralDecision(base);
  const noEntry = requireConfirmedEntry(wait, null);
  assert.equal(noEntry.direction, "WAIT");
  for (const direction of ["RISE", "FALL"] as const) {
    const laterAnalysis = { ...analysis, direction, risk: "low" as const, rejectionReasons: [], explanation: `${direction} setup` };
    const later = createCentralDecision({ ...base, analysis: laterAnalysis });
    const stillWaiting = requireConfirmedEntry(later, { status: "APPROACHING", reason: "Wait for candle confirmation" });
    assert.equal(stillWaiting.direction, "WAIT");
    const confirmed = requireConfirmedEntry(later, { status: "CONFIRMED", reason: "Verified entry confirmed" });
    assert.equal(confirmed.direction, direction);
  }
});

test("one-click Demo orders validate direction and buy the fresh proposal in one request", () => {
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  const quote = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/route.ts"), "utf8");
  const purchase = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/[id]/purchase/route.ts"), "utf8");
  assert.match(terminal, /const tradeDecision = .*freshScan\?\.direction/);
  assert.match(terminal, /disabled=\{demoBusy \|\| !canRequestScannedTrade \|\| freshScan\?\.direction !== "RISE"\}[^>]*onClick=\{\(\) => requestDemoQuote\("RISE"\)\}/);
  assert.match(terminal, /disabled=\{demoBusy \|\| !canRequestScannedTrade \|\| freshScan\?\.direction !== "FALL"\}[^>]*onClick=\{\(\) => requestDemoQuote\("FALL"\)\}/);
  assert.match(terminal, /if \(blockReason\) \{ setDemoError\(blockReason\); return; \}/);
  assert.match(terminal, /intent: "purchase", signalId, direction, accountId/);
  assert.match(terminal, /Deriv confirmed Demo contract #\$\{result\.contractId\}/);
  assert.doesNotMatch(terminal, /CONFIRM DEMO|manualConfirmation: true/);
  assert.match(terminal, /WAIT — NO TRADE/);
  assert.match(terminal, /dashboardDecision = latestDashboardSignal\?\.direction \?\? "WAIT"/);
  assert.match(quote, /authorizeTradeDirection\(/);
  assert.match(quote, /marketMoved: true/);
  assert.match(quote, /Fresh authoritative Deriv analysis is unavailable/);
  assert.match(purchase, /manualConfirmation\?: unknown[\s\S]{0,40}!== true/);
  assert.match(purchase, /authorizeTradeDirection\(/);
  assert.match(purchase, /proposal_expires_at\)\.getTime\(\) <= Date\.now\(\)/);
  assert.match(purchase, /fresh: Date\.now\(\) < new Date\(authoritative\.decision\.expiresAt\)\.getTime\(\)/);
  assert.doesNotMatch(purchase, /signalAgeMs > 45000|signal\.outcome \|\| signalAgeMs/);
  assert.match(purchase, /marketMoved: true/);
  assert.ok(purchase.indexOf("authorizeTradeDirection(") < purchase.indexOf("begin_deriv_demo_purchase_guarded"));
  assert.doesNotMatch(terminal, /\bcurrentAnalysis\.direction/);
});

test("failed Deriv market-data fetches preserve a safe diagnostic for production debugging", () => {
  const route = readFileSync(join(process.cwd(), "src/app/api/analysis/evaluate/route.ts"), "utf8");
  assert.match(route, /catch \(error\)[\s\S]*?analysis\.evaluate\.deriv_market_data_failed/);
  assert.match(route, /Diagnostic: \$\{detail\}/);
  assert.match(route, /slice\(0, 180\)/);
});

test("multi-timeframe candle requests validate Deriv's protocol response type", () => {
  const marketData = readFileSync(join(process.cwd(), "src/lib/deriv/public-market.ts"), "utf8");
  const socket = readFileSync(join(process.cwd(), "src/lib/deriv/demo-ws.ts"), "utf8");
  assert.match(marketData, /unique\.map\(granularity => requestDerivMessage\(socket,[\s\S]*?granularity, style: "candles" \}, "candles"\)\)/);
  assert.match(socket, /message\.msg_type !== expectedType/);
  assert.match(socket, /message\.req_id !== reqId/);
  assert.doesNotMatch(marketData, /`candles_\$\{granularity\}`/);
});

test("analysis reports real candle indicators and never labels the score a probability", () => {
  const { ticks, candles } = fixture();
  const result = analyzeMarketData({ ticks, candles });
  assert.equal(result.candleCount, 50);
  assert.ok(result.emaFast !== null && result.emaSlow !== null);
  assert.ok(result.ema50 !== null && result.macd !== null && result.macdSignal !== null && result.bollingerPosition !== null);
  assert.ok(result.rsi14 !== null);
  assert.ok(result.atrPct !== null);
  assert.equal(typeof result.explanation, "string");
  assert.ok(result.evidenceScore <= 90);
});

test("malformed candle OHLC is ignored", () => {
  const { ticks, candles } = fixture();
  candles[49] = { ...candles[49], low: candles[49].high + 1 };
  const result = analyzeMarketData({ ticks, candles });
  assert.equal(result.candleCount, 49);
});

test("tick indicators normalize out-of-order input before selecting recent momentum", () => {
  const { ticks, candles } = fixture();
  const ordered = analyzeMarketData({ ticks, candles });
  const shuffled = analyzeMarketData({ ticks: [...ticks].reverse(), candles });
  assert.equal(shuffled.direction, ordered.direction);
  assert.equal(shuffled.trendBps, ordered.trendBps);
  assert.equal(shuffled.momentumBps, ordered.momentumBps);
});

test("recorded Deriv snapshot excludes still-forming timeframe candles from analysis", () => {
  const recorded = JSON.parse(readFileSync(join(process.cwd(), "tests/fixtures/deriv-1HZ100V-recorded-20261206.json"), "utf8")) as {
    source: string; symbol: string; fetchedAt: string; ticks: TickObservation[]; candlesByTimeframe: Record<number, CandleObservation[]>;
  };
  assert.match(recorded.source, /^Deriv public market-data WebSocket/);
  assert.equal(recorded.symbol, "1HZ100V");
  const asOf = recorded.ticks.at(-1)!.epoch;
  const completed = closedCandlesByTimeframe(recorded.candlesByTimeframe, asOf);
  for (const [timeframe, candles] of Object.entries(completed)) {
    assert.ok(candles.length > 30, `${timeframe}s completed history should remain usable`);
    assert.ok(candles.every(candle => candle.epoch + Number(timeframe) <= asOf), `${timeframe}s analysis must exclude partial/future candles`);
    assert.ok(candles.length < recorded.candlesByTimeframe[Number(timeframe)].length, `${timeframe}s latest Deriv candle was still forming at snapshot time`);
  }
});

test("recorded Deriv tick replay evaluates the real decision and entry pipeline without look-ahead", () => {
  const snapshot = JSON.parse(readFileSync(join(process.cwd(), "tests/fixtures/deriv-1HZ100V-recorded-20261206.json"), "utf8")) as {
    source: string; symbol: string; ticks: TickObservation[]; candlesByTimeframe: Record<number, CandleObservation[]>;
  };
  const tickHistory = JSON.parse(readFileSync(join(process.cwd(), "tests/fixtures/deriv-1HZ100V-ticks-20261206.json"), "utf8")) as { source: string; ticks: TickObservation[] };
  assert.match(tickHistory.source, /^Deriv public market-data WebSocket/);
  const maxEpoch = snapshot.ticks.at(-1)!.epoch;
  const ticks = tickHistory.ticks.filter(tick => tick.epoch <= maxEpoch).sort((a, b) => a.epoch - b.epoch);
  const sampleEpochs = Array.from({ length: Math.floor((maxEpoch - ticks[120].epoch) / 60) }, (_, index) => ticks[120].epoch + index * 60);
  const durationMetrics = [5, 10, 15].map(durationMinutes => {
    const tally = { samples: 0, rise: 0, fall: 0, wait: 0, resolvedSignals: 0, directionallyCorrect: 0, meanMoveBps: 0 };
    const waitReasons = new Map<string, number>();
    for (const epoch of sampleEpochs) {
      const observed = ticks.filter(tick => tick.epoch <= epoch).slice(-120);
      if (observed.length < 40) continue;
      const current = observed.at(-1)!;
      const { analysis, timeframeConfirmation } = analyzeAcrossTimeframes({ ticks: observed, candlesByTimeframe: snapshot.candlesByTimeframe, primaryTimeframe: 60, contractDurationMinutes: durationMinutes, asOfEpoch: current.epoch });
      const provisional = createCentralDecision({
        analysis, market: snapshot.symbol, timeframeSeconds: 60, evaluatedAt: new Date(current.epoch * 1000).toISOString(), expiresAt: new Date((current.epoch + 60) * 1000).toISOString(),
        apiVerification: "VERIFIED", visualVerification: "NOT_SHARED", timeframeConfirmation,
        performance: { availability: "UNKNOWN", resolvedDirectionalSignals: 0, correctDirectionalSignals: 0, directionalHitRate: null, confidenceCalibrationAvailable: false },
        risk: { level: analysis.risk, tradingEnabled: true, emergencyStop: false, maxStake: 1, dailyLossLimit: 5, maxOpenContracts: 1, sessionLimits: "ENFORCED_BY_DERIV_DEMO_RISK_ENGINE" },
      });
      const candles = closedCandlesByTimeframe(snapshot.candlesByTimeframe, current.epoch)[60] ?? [];
      const bias = inferShortTermBias(analysis);
      const scanDirection = provisional.direction === "WAIT" ? bias : provisional.direction;
      const timeframeAllowsEntry = timeframeConfirmation.status === "ALIGNED" || timeframeConfirmation.status === "NEUTRAL";
      const scan = scanMarketStructure({ market: snapshot.symbol, timeframeSeconds: 60, durationMinutes, ticks: observed, candles, analysis, centralDirection: scanDirection, timeframeAligned: timeframeConfirmation.status === "ALIGNED", timeframeAllowsEntry, now: current.epoch });
      const setup = scanDirection === "RISE" || scanDirection === "FALL" ? scan?.setups[scanDirection] ?? null : null;
      const biasConfirmed = promoteConfirmedBiasEntry(provisional, bias, setup);
      const decision = requireConfirmedEntry(biasConfirmed, biasConfirmed.direction === "RISE" || biasConfirmed.direction === "FALL" ? scan?.setups[biasConfirmed.direction] ?? null : null);
      tally.samples++;
      if (decision.direction === "RISE") tally.rise++;
      else if (decision.direction === "FALL") tally.fall++;
      else tally.wait++;
      for (const reason of decision.rejectionReasons) waitReasons.set(reason, (waitReasons.get(reason) ?? 0) + 1);
      const future = ticks.find(tick => tick.epoch >= current.epoch + durationMinutes * 60);
      if (future && decision.direction !== "WAIT") {
        tally.resolvedSignals++;
        const moveBps = (future.quote / current.quote - 1) * 10_000;
        tally.meanMoveBps += decision.direction === "RISE" ? moveBps : -moveBps;
        if ((decision.direction === "RISE" && moveBps > 0) || (decision.direction === "FALL" && moveBps < 0)) tally.directionallyCorrect++;
      }
    }
    const dominantWaitReasons = [...waitReasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    console.log(`Deriv 1HZ100V replay ${durationMinutes}m`, { ...tally, directionalAccuracy: tally.resolvedSignals ? tally.directionallyCorrect / tally.resolvedSignals : null, averageSignedMoveBps: tally.resolvedSignals ? tally.meanMoveBps / tally.resolvedSignals : null, dominantWaitReasons });
    assert.ok(tally.samples >= 20, `expected a meaningful replay sample for ${durationMinutes}m`);
    return tally;
  });
  assert.deepEqual(durationMetrics.map(metric => metric.samples), [durationMetrics[0].samples, durationMetrics[0].samples, durationMetrics[0].samples]);
});

test("tick benchmark reports a real chronological holdout sample", () => {
  const ticks = Array.from({ length: 700 }, (_, i) => ({ quote: 100 + i * 0.02 + Math.sin(i / 3) * 0.005, epoch: 1_700_000_000 + i }));
  const result = runWalkForwardBacktest(ticks);
  assert.match(result.strategyVersion, /tick-benchmark/);
  assert.ok(result.holdout.totalSignals > 0);
  assert.ok(result.holdout.resolvedDirectional > 0);
  assert.ok(result.limitations.some(item => item.includes("does not run the live multi-evidence")));
});

test("confirmed directional outputs require aligned tick, EMA, and structure evidence", () => {
  for (const sign of [1, -1] as const) {
    const candles: CandleObservation[] = [];
    let price = 100;
    for (let i = 0; i < 50; i++) {
      const open = price;
      const move = i === 49 ? 0.075 : i % 2 === 0 ? 0.06 : -0.055;
      price += move * sign;
      candles.push({ epoch: 1_700_000_000 + i * 60, open, high: Math.max(open, price) + 0.01, low: Math.min(open, price) - 0.01, close: price });
    }
    const ticks: TickObservation[] = Array.from({ length: 50 }, (_, i) => ({ quote: 110 + sign * i * 0.0002, epoch: 1_700_000_000 + i }));
    const result = analyzeMarketData({ ticks, candles });
    assert.equal(result.direction, sign > 0 ? "RISE" : "FALL", result.explanation);
    assert.ok(result.invalidation.length > 0);
  }
});

test("aligned trend continuation can confirm when the latest candle is bullish without a breakout", () => {
  const candles: CandleObservation[] = [];
  for (let i = 0; i < 60; i++) {
    let close = 100 + i * 0.055 + Math.sin(i * 1.1) * 0.28;
    if (i === 59) close = candles[58].close + 0.04;
    const open = i === 0 ? 100 : candles[i - 1].close;
    candles.push({ epoch: 1_700_000_000 + i * 60, open, high: Math.max(open, close) + 0.03, low: Math.min(open, close) - 0.03, close });
  }
  candles[58] = { ...candles[58], high: candles[59].close + 0.05 };
  const ticks: TickObservation[] = Array.from({ length: 60 }, (_, i) => ({ quote: 100 + i * 0.025 + Math.sin(i * 1.3) * 0.004, epoch: 1_700_000_000 + i }));
  const result = analyzeMarketData({ ticks, candles });
  assert.ok(!result.structure.includes("breakout"));
  assert.equal(result.direction, "RISE", result.explanation);
  assert.ok(result.evidence.some(item => item.includes("Trend and candle structure agree on upward pressure") || item.includes("bullish candle confirm upward continuation")));
});

test("stored longer-horizon disagreement is context instead of a short-term veto", () => {
  const { ticks, candles } = fixture();
  const currentEpoch = ticks.at(-1)!.epoch;
  const result = analyzeMarketData({ ticks, candles, historicalTicks: [
    { quote: 120, epoch: currentEpoch - 86401 },
    { quote: 110, epoch: currentEpoch },
  ] });
  assert.equal(result.direction, "RISE", result.explanation);
  assert.ok(result.evidence.some(reason => reason.includes("Stored one-day change") && reason.includes("longer-horizon context")));
  assert.ok(result.evidence.some(reason => reason.includes("RSI") && reason.includes("bounded continuation entry")));
  assert.ok(!result.rejectionReasons.some(reason => reason.includes("one-day price movement conflicts")));
});

test("higher-timeframe checks are bounded by the selected contract horizon", () => {
  const central = readFileSync(join(process.cwd(), "src/lib/analysis/central-engine.ts"), "utf8");
  assert.match(central, /const confirmationWindowSeconds = Math\.max\(input\.primaryTimeframe, \(input\.contractDurationMinutes \?\? 1\) \* 60\)/);
  assert.match(central, /item\.timeframeSeconds <= confirmationWindowSeconds/);
  assert.match(central, /const unavailableTimeframes = confirmationAnalyses\.map/);
});

test("a pending candle keeps its short-term two-of-three bias and longer context cannot mislabel WAIT as conflict", () => {
  const { ticks, candles } = fixture();
  const raw = analyzeMarketData({ ticks, candles });
  const pending = { ...raw, direction: "WAIT" as const };
  assert.equal(inferShortTermBias(pending), "RISE");
  const decision = createCentralDecision({
    analysis: pending, market: "R_100", timeframeSeconds: 60, evaluatedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 30_000).toISOString(),
    apiVerification: "VERIFIED", visualVerification: "NOT_SHARED",
    timeframeConfirmation: { status: "ALIGNED", alignedTimeframes: [300], conflictTimeframes: [], unavailableTimeframes: [], referenceDirection: "RISE" },
    performance: { availability: "UNKNOWN", resolvedDirectionalSignals: 0, correctDirectionalSignals: 0, directionalHitRate: null, confidenceCalibrationAvailable: false },
    risk: { level: raw.risk, tradingEnabled: true, emergencyStop: false, maxStake: 1, dailyLossLimit: 5, maxOpenContracts: 1, sessionLimits: "ENFORCED_BY_DERIV_DEMO_RISK_ENGINE" },
  });
  assert.equal(decision.direction, "WAIT", "a directional bias does not bypass the missing candle trigger");
  assert.ok(!decision.rejectionReasons.some(reason => reason.includes("conflict")));
});

test("a WAIT caused only by missing candle structure can promote after the bounded entry confirms", () => {
  const { ticks, candles } = fixture();
  const raw = analyzeMarketData({ ticks, candles });
  const pending = { ...raw, direction: "WAIT" as const, rejectionReasons: ["A candle structure confirmation is missing."] };
  const decision = createCentralDecision({
    analysis: pending, market: "R_100", timeframeSeconds: 60, evaluatedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 30_000).toISOString(),
    apiVerification: "VERIFIED", visualVerification: "NOT_SHARED",
    timeframeConfirmation: { status: "ALIGNED", alignedTimeframes: [300], conflictTimeframes: [], unavailableTimeframes: [], referenceDirection: "RISE" },
    performance: { availability: "UNKNOWN", resolvedDirectionalSignals: 0, correctDirectionalSignals: 0, directionalHitRate: null, confidenceCalibrationAvailable: false },
    risk: { level: "moderate", tradingEnabled: true, emergencyStop: false, maxStake: 1, dailyLossLimit: 5, maxOpenContracts: 1, sessionLimits: "ENFORCED_BY_DERIV_DEMO_RISK_ENGINE" },
  });
  const setup = { direction: "RISE", status: "CONFIRMED", reason: "zone, candle, and momentum confirmed" };
  const promoted = promoteConfirmedBiasEntry(decision, "RISE", setup);
  assert.equal(promoted.direction, "RISE");
  assert.equal(promoted.riskAssessment.executionEligible, false, "market eligibility is not broker risk authorization");
  assert.equal(requireConfirmedEntry(promoted, setup).direction, "RISE");
  assert.equal(promoteConfirmedBiasEntry(decision, "RISE", { ...setup, status: "POTENTIAL" }).direction, "WAIT");
  assert.equal(promoteConfirmedBiasEntry(decision, "RISE", setup).direction, "RISE");
  const conflictDecision = { ...decision, timeframeConfirmation: { status: "CONFLICT" as const, alignedTimeframes: [], conflictTimeframes: [300], unavailableTimeframes: [], referenceDirection: "RISE" as const } };
  assert.equal(promoteConfirmedBiasEntry(conflictDecision, "RISE", setup).direction, "WAIT");
  const highRiskDecision = { ...decision, riskAssessment: { ...decision.riskAssessment, level: "high" as const } };
  assert.equal(promoteConfirmedBiasEntry(highRiskDecision, "RISE", setup).direction, "WAIT");
});

test("5m forecasts use completed 5m candles and ignore faster or slower candle flips", () => {
  const makeCandles = (period: number, direction: 1 | -1, base: number): CandleObservation[] => Array.from({ length: 80 }, (_, index) => {
    const open = base + direction * index * 0.1;
    const close = open + direction * 0.1;
    return { epoch: 1_700_000_000 + 80 * 3600 - 80 * period + index * period, open, high: Math.max(open, close) + 0.01, low: Math.min(open, close) - 0.01, close };
  });
  const candlesByTimeframe = { 60: makeCandles(60, 1, 100), 300: makeCandles(300, 1, 100), 900: makeCandles(900, -1, 200), 3600: makeCandles(3600, -1, 300) };
  const asOf = candlesByTimeframe[60].at(-1)!.epoch + 60;
  const ticks: TickObservation[] = Array.from({ length: 120 }, (_, index) => ({ quote: 108 - index * 0.001, epoch: asOf - 119 + index }));
  const result = analyzeAcrossTimeframes({ ticks, candlesByTimeframe, primaryTimeframe: 60, contractDurationMinutes: 5, asOfEpoch: asOf });
  assert.equal(result.analysis.direction, "RISE", result.analysis.explanation);
  assert.equal(result.forecastTimeframeSeconds, 300);
  assert.ok(result.analysis.evidence.some(reason => reason.includes("completed candles at the selected contract horizon")));
  assert.deepEqual(result.timeframeConfirmation.alignedTimeframes, []);
  assert.deepEqual(result.timeframeConfirmation.conflictTimeframes, []);
  assert.equal(result.timeframeConfirmation.status, "NEUTRAL");
});

test("paper migration keeps broker execution out and defines database risk guards", () => {
  const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261205060000_safe_paper_trading.sql"), "utf8");
  assert.match(sql, /security definer[\s\S]*?auth\.uid\(\)/i);
  for (const guard of ["stake_exceeds_limit", "daily_loss_limit_reached", "maximum_drawdown_reached", "consecutive_loss_limit_reached", "maximum_open_trades_reached", "cooldown_active", "paper_emergency_stop", "market_data_stale", "signal_already_used"]) assert.ok(sql.includes(guard), `missing SQL guard: ${guard}`);
  assert.match(sql, /unique \(user_id, signal_id\)/i);
  assert.match(sql, /after insert on public\.market_snapshots/i);
  assert.match(sql, /then stake else -stake/i);
  assert.doesNotMatch(sql, /\b(?:buy|sell)\s*\(/i);
});

test("market persistence is server-verified and unverified legacy signals cannot trade", () => {
  const integrity = readFileSync(join(process.cwd(), "supabase/migrations/20261205080000_verified_market_data.sql"), "utf8");
  const paper = readFileSync(join(process.cwd(), "supabase/migrations/20261205060000_safe_paper_trading.sql"), "utf8");
  const demo = readFileSync(join(process.cwd(), "supabase/migrations/20261205070000_deriv_demo_contracts.sql"), "utf8");
  assert.match(integrity, /revoke insert, update, delete on public\.market_snapshots from anon, authenticated/i);
  assert.match(integrity, /data_verified boolean not null default false/i);
  assert.match(integrity, /alter table public\.market_candles add column if not exists data_verified/i);
  assert.match(paper, /not v_signal\.data_verified/i);
  assert.match(demo, /not v_signal\.data_verified/i);
  assert.match(demo, /grant execute on function public\.reserve_deriv_demo_contract[\s\S]*?to service_role/i);
  assert.doesNotMatch(demo, /grant execute on function public\.reserve_deriv_demo_contract[\s\S]*?to authenticated/i);
});

test("Deriv orders are explicitly Demo-only and use a validated proposal ID", () => {
  const execution = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/route.ts"), "utf8");
  const purchase = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/[id]/purchase/route.ts"), "utf8");
  const transport = readFileSync(join(process.cwd(), "src/lib/deriv/demo-ws.ts"), "utf8");
  const recovery = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/[id]/route.ts"), "utf8");
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  const settingsPage = readFileSync(join(process.cwd(), "src/components/settings/trading-settings.tsx"), "utf8");
  const rejectProposal = readFileSync(join(process.cwd(), "supabase/migrations/20261206210000_reject_unsubmitted_demo_proposals.sql"), "utf8");
  assert.match(execution, /openDerivDemoSocket\(auth\.token, account\.account_id\)/);
  assert.match(execution, /account_type\?\.toLowerCase\(\) === "demo"/);
  assert.match(execution, /intent: z\.literal\("purchase"\)/);
  assert.match(execution, /mark_deriv_demo_proposal_ready/);
  assert.match(execution, /requestDerivMessage\(socket, \{ buy: proposalId, price: askPrice \}, "buy"\)/);
  assert.ok(execution.indexOf("proposal: 1") < execution.indexOf("requestDerivMessage(socket, { buy: proposalId"));
  assert.match(execution, /begin_deriv_demo_purchase_guarded/);
  assert.match(execution, /retryBlocked: true/);
  assert.match(execution, /DerivRequestError/);
  assert.match(purchase, /begin_deriv_demo_purchase/);
  assert.match(purchase, /buy: trade\.proposal_id, price: Number\(trade\.ask_price\)/);
  assert.match(rejectProposal, /status = 'rejected'[\s\S]*?status = 'proposal_ready'[\s\S]*?contract_id is null/i);
  assert.match(execution, /const ticks = authoritative\.data\.ticks/);
  assert.match(execution, /authoritative\.data\.candlesByTimeframe\[60\]/);
  assert.doesNotMatch(execution, /openDerivPublicSocket|contracts_for/);
  assert.match(recovery, /statement: 1, action_type: "buy"/);
  assert.match(recovery, /matching\.length !== 1/);
  assert.match(transport, /pathname !== "\/trading\/v1\/options\/ws\/demo"/);
  assert.match(transport, /new DerivRequestError\(expectedType/);
  assert.match(purchase, /rejection\?\.providerMessage/);
  assert.doesNotMatch(transport, /\/trading\/v1\/options\/ws\/real/);
  assert.match(terminal, /max="100000" step="0\.01" value=\{demoStake\}/);
  assert.match(terminal, /<details className="trade-order-settings">[\s\S]*?name="max_stake"[\s\S]*?Save trade settings/);
  assert.doesNotMatch(settingsPage, /Demo risk limits|max_stake|settings-risk-form/);
});

test("main application has no paper-trading API routes", () => {
  assert.equal(existsSync(join(process.cwd(), "src/app/api/paper/trades/route.ts")), false);
  assert.equal(existsSync(join(process.cwd(), "src/app/api/paper/risk/route.ts")), false);
});

test("Deriv OAuth rejects a PAT-as-client-ID and checks the exact deployed callback path", () => {
  const oauth = readFileSync(join(process.cwd(), "src/app/api/deriv/oauth/start/route.ts"), "utf8");
  assert.match(oauth, /clientId\?\.toLowerCase\(\)\.startsWith\("pat_"\)/);
  assert.match(oauth, /callback\.pathname !== "\/api\/deriv\/oauth\/callback"/);
  assert.match(oauth, /callback\.origin !== origin/);
  assert.match(oauth, /https:\/\/auth\.deriv\.com\/oauth2\/auth/);
});

test("Deriv login backfills legacy broker mappings through the identity migration RPC", () => {
  const identity = readFileSync(join(process.cwd(), "src/lib/deriv/identity.ts"), "utf8");
  assert.match(identity, /p_preferred_user_id: preferredUserId \?\? mappedUsers\[0\] \?\? null/);
});

test("chart stays clear of repeated AI signal markers and retains confirmed Deriv contract IDs", () => {
  const chart = readFileSync(join(process.cwd(), "src/components/dashboard/deriv-candlestick-chart.tsx"), "utf8");
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  assert.doesNotMatch(chart, /signal\.evaluated_at|AI \$\{signal\.direction\}/);
  assert.match(chart, /DERIV DEMO ENTRY #\$\{trade\.contract_id\}/);
  assert.match(chart, /\$\{trade\.id\}:settlement/);
  assert.match(terminal, /signal_id: trade\.signal_id/);
});

test("Trade scan uses verified Deriv analysis and only enables a fresh matching quote request", () => {
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  const evaluate = readFileSync(join(process.cwd(), "src/app/api/analysis/evaluate/route.ts"), "utf8");
  const snapshot = readFileSync(join(process.cwd(), "src/app/api/market/snapshots/route.ts"), "utf8");
  const migration = readFileSync(join(process.cwd(), "supabase/migrations/20261206100000_time_horizon_signal_outcomes.sql"), "utf8");
  const execution = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/route.ts"), "utf8");
  const purchase = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/[id]/purchase/route.ts"), "utf8");
  assert.match(terminal, /fetch\("\/api\/analysis\/evaluate"/);
  assert.match(terminal, /SCAN MARKET/);
  assert.match(terminal, /freshScan\.direction !== "WAIT"/);
  assert.match(terminal, /forecastEntryDrawing/);
  assert.match(terminal, /scan-entry-\$\{direction\}/);
  assert.match(terminal, /entry level \{priceLabel\(entryLevelPrice\)\}/);
  assert.doesNotMatch(terminal, /activeEntryDrawing|scan-MAJOR_SUPPORT/);
  assert.match(terminal, /restoredScan\.scannedAt/);
  assert.match(terminal, /const forecastDirection = freshScan\?\.direction/);
  assert.match(terminal, /entryZoneExplanation/);
  assert.match(terminal, /shortTermBias/);
  assert.match(terminal, /stake is not submitted/);
  assert.match(terminal, /AI ENTRY STATUS/);
  assert.doesNotMatch(terminal, /WAIT: no order can be requested\. Rescan after the next market movement/);
  assert.match(terminal, /scanResult\.durationMinutes === contractDurationMinutes/);
  assert.match(terminal, /executeDemo\(freshScan\.signalId, freshScan\.direction/);
  assert.match(terminal, /useState\(5\)/);
  assert.match(terminal, /\[1, 2, 5, 10, 15\]\.map\(value/);
  assert.match(terminal, /Automatic scans refresh every 15 seconds/);
  assert.doesNotMatch(terminal, /MONITOR FOR ENTRY|ENABLE ENTRY ALERTS|scanner-monitor-button/);
  assert.match(terminal, /setEntryAlert\(Boolean\(alertKey && visualAgrees/);
  assert.match(terminal, /if \(refreshForNewSignal\) \{[\s\S]*?await scanMarket\(\)/);
  assert.match(terminal, /setDemoError\(refreshForNewSignal \? ""/);
  assert.match(terminal, /setDemoError\(refreshForNewSignal \? ""/);
  assert.match(terminal, /result\.code === "signal_already_executed"/);
  assert.match(terminal, /Refreshing verified market data for a new eligible signal/);
  assert.doesNotMatch(execution, /This signal already has an execution record\. It will not be purchased again\./);
  assert.doesNotMatch(execution + purchase, /latest verified \d+-minute scan changed before the quote|the current forecast will be refreshed; no quote was requested/i);
  assert.match(execution + purchase, /Market conditions changed during the order check/);
  assert.match(execution, /currentDirection: authoritative\.decision\.direction/);
  assert.match(evaluate, /outcome_horizon_seconds: parsed\.data\.durationMinutes \* 60/);
  assert.match(snapshot, /laterTicks\.find\(tick => tick\.observed_at >= targetTime\)/);
  assert.match(migration, /outcome_horizon_seconds integer/);
  assert.match(execution, /Number\(signal\.duration_minutes\) !== parsed\.data\.durationMinutes/);
});

test("Demo manual and AI close paths verify an open sellable contract and use configured exit guards", () => {
  const closeRoute = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/[id]/close/route.ts"), "utf8");
  const closeMigration = readFileSync(join(process.cwd(), "supabase/migrations/20261206110000_demo_contract_early_close_guard.sql"), "utf8");
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  assert.match(closeRoute, /openDerivDemoSocket/);
  assert.match(closeRoute, /isDerivFlag\(before\.is_valid_to_sell\)/);
  assert.match(closeRoute, /isDerivFlag\(after\.is_sold\)/);
  assert.match(closeRoute, /Deriv rejected the close/);
  assert.match(closeRoute, /sell: contractId, price: 0/);
  assert.match(readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/[id]/route.ts"), "utf8"), /isDerivFlag\(contract\.is_valid_to_sell\)/);
  assert.match(closeRoute, /sell: contractId, price: 0/);
  assert.match(closeMigration, /begin_deriv_demo_close/);
  assert.match(terminal, /reachedTakeProfit/);
  assert.match(terminal, /reachedStopLoss/);
  assert.match(terminal, /canCloseForReversal = reversalScan && isDerivFlag\(contract\.is_valid_to_sell\) && typeof contract\.profit === "number"[^;]*contract\.profit > 0/);
  assert.match(terminal, /const timer = setInterval\(\(\) => void monitor\(\), 10000\)/);
  assert.match(terminal, /snapshot\?\.expiresAt \? snapshot\.expiresAt \* 1000/);
  assert.match(terminal, /timeRemaining\(trade, snapshot\)/);
  assert.match(terminal, /function OpenTradeCard/);
  assert.match(terminal, /CLOSE TRADE AT DERIV PRICE/);
  assert.match(terminal, /openTradesForSelectedMarket = demoTrades\.filter\(trade => trade\.status === "open" && trade\.market_symbol === symbol && trade\.account_id === selectedDemoAccountId\)/);
  assert.match(terminal, /Close contract/);
});

test("Deriv contract flags accept current numeric and legacy boolean encodings", () => {
  for (const value of [true, 1, "1"]) assert.equal(isDerivFlag(value), true);
  for (const value of [false, 0, "0", null, undefined, "true"]) assert.equal(isDerivFlag(value), false);
});

test("Demo performance is complete and grouped by account and currency", () => {
  const migration = readFileSync(join(process.cwd(), "supabase/migrations/20261205110000_demo_performance_and_breakeven.sql"), "utf8");
  const route = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/route.ts"), "utf8");
  const dashboard = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  assert.match(migration, /security invoker[\s\S]*?where t\.user_id=auth\.uid\(\)[\s\S]*?group by t\.account_id,t\.currency/i);
  assert.match(migration, /realized_payout_total numeric/);
  assert.match(migration, /status in \('won','lost','sold','breakeven'\)/);
  assert.match(route, /rpc\("get_deriv_demo_performance"\)/);
  assert.match(dashboard, /row\.account_id === selectedDemoAccountId/);
  assert.match(dashboard, /breakeven_contracts/);
});

test("screen observation requires consent, stays transient, cross-checks the central engine, and fails closed", () => {
  const route = readFileSync(join(process.cwd(), "src/app/api/analysis/visual/route.ts"), "utf8");
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  assert.match(terminal, /getDisplayMedia\(\{ video:/);
  assert.match(terminal, /audio: false/);
  assert.match(terminal, /addEventListener\("ended", stopScreenShare/);
  assert.match(terminal, /screenRequestRef\.current\?\.abort\(\)/);
  assert.match(terminal, /setTimeout\(\(\) => void captureVisualFrame\(\), 15_000\)/);
  assert.match(route, /getClaims\(\)/);
  assert.match(route, /store: false/);
  assert.match(route, /fetchDerivMultiTimeframeData\(expectedSymbol, \[60, 300, 900, 3600, expectedTimeframe\]\)/);
  assert.match(route, /analyzeAcrossTimeframes\(/);
  assert.match(route, /analyzeAcrossTimeframes\(\{ ticks: marketData\.ticks, candlesByTimeframe: marketData\.candlesByTimeframe, primaryTimeframe: expectedTimeframe, contractDurationMinutes: expectedDurationMinutes, historicalTicks \}\)/);
  for (const gate of ["expectedSymbol", "expectedTimeframe", "expectedStake", "expectedCurrency", "expectedAccountMode", "visiblePrice", "chartTrend", "candlePattern"]) assert.ok(route.includes(gate), `missing visual/API verification: ${gate}`);
  assert.match(route, /createCentralDecision\(/);
  assert.match(route, /verifyVisualMarket\(/);
  assert.match(route, /executionAllowed: false/);
  assert.match(route, /executionAllowed: false/);
  assert.doesNotMatch(route, /\.from\([^)]*\)\.(?:insert|upsert)\(/);
  assert.match(terminal, /screenShareActive && \(!freshVisualResult \|\| freshVisualResult\.overallVerification !== "VERIFIED" \|\| freshVisualResult\.decision\.direction !== freshScan\?\.direction\)/);
});

test("Demo automation arms explicitly and routes every order through guarded Demo execution", () => {
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  const purchase = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/[id]/purchase/route.ts"), "utf8");
  const guard = readFileSync(join(process.cwd(), "supabase/migrations/20261205120000_demo_purchase_stop_guard.sql"), "utf8");
  assert.match(terminal, /Arm automatic Demo trading/);
  assert.match(terminal, /trading_enabled \|\| demoRisk\.emergency_stop/);
  assert.match(terminal, /intent: "purchase", signalId, direction: automationDecisionRef\.current, accountId/);
  const automaticFlow = terminal.slice(terminal.indexOf("const runAutomatedDemo"), terminal.indexOf("const toggleAutomation"));
  assert.match(automaticFlow, /purchase\.contractId/);
  assert.match(automaticFlow, /if \(!automationActiveRef\.current/);
  assert.match(terminal, /openForAccount >= Math\.max\(1, demoRisk\.max_open_contracts\)/);
  assert.doesNotMatch(automaticFlow, /\/purchase/);
  assert.match(terminal, /confirmed signals may be purchased automatically/);
  assert.doesNotMatch(terminal, /manualConfirmation: true/);
  assert.match(terminal, /CURRENT TAB SESSION/);
  assert.match(terminal, /if \(pageMode === "trade"\) return;[\s\S]*setAutomationActive\(false\)/);
  assert.match(purchase, /begin_deriv_demo_purchase_guarded/);
  assert.match(guard, /select \* into v_settings[\s\S]*for update/i);
  assert.match(guard, /not v_settings\.trading_enabled or v_settings\.emergency_stop/i);
  assert.match(guard, /to service_role/i);
});


test("central decision forces WAIT on unknown or conflicting verification and carries risk and learning context", () => {
  const { ticks, candles } = fixture();
  const analysis = analyzeMarketData({ ticks, candles });
  const base = {
    analysis, market: "R_100", timeframeSeconds: 60, evaluatedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 40_000).toISOString(),
    performance: { availability: "VERIFIED" as const, resolvedDirectionalSignals: 12, correctDirectionalSignals: 8, directionalHitRate: 2 / 3, verifiedDemoContracts: 4, realizedDemoProfitLoss: -1.2, confidenceCalibrationAvailable: false as const },
    risk: { level: analysis.risk, tradingEnabled: true, emergencyStop: false, maxStake: 2, dailyLossLimit: 20, maxOpenContracts: 1, sessionLimits: "ENFORCED_BY_DERIV_DEMO_RISK_ENGINE" as const },
    contract: { stake: 1, currency: "USD", durationValue: 1, durationUnit: "m" as const, accountMode: "DEMO" as const },
  };
  const unknown = createCentralDecision({ ...base, apiVerification: "VERIFIED", visualVerification: "UNKNOWN" });
  assert.equal(unknown.direction, "WAIT");
  assert.equal(unknown.contractParameters, null);
  assert.equal(unknown.priorPerformance.verifiedDemoContracts, 4);
  const conflict = createCentralDecision({ ...base, apiVerification: "DISAGREEMENT", visualVerification: "VERIFIED" });
  assert.equal(conflict.direction, "WAIT");
  const timeframeConflict = createCentralDecision({ ...base, apiVerification: "VERIFIED", visualVerification: "NOT_SHARED", timeframeConfirmation: { status: "CONFLICT", alignedTimeframes: [300], conflictTimeframes: [900], unavailableTimeframes: [3600] } });
  assert.equal(timeframeConflict.direction, "WAIT");
  assert.equal(timeframeConflict.contractParameters, null);
  assert.ok(timeframeConflict.rejectionReasons.some(reason => reason.includes("Deriv candle trends at") && reason.includes("15m")));
  assert.ok(timeframeConflict.rejectionReasons.some(reason => reason.includes("oppose the short-term setup") && reason.includes("aligned at 5m")));
  const timeframeUnknown = createCentralDecision({ ...base, apiVerification: "VERIFIED", visualVerification: "NOT_SHARED", timeframeConfirmation: { status: "INSUFFICIENT", alignedTimeframes: [], conflictTimeframes: [], unavailableTimeframes: [300, 900, 3600] } });
  assert.equal(timeframeUnknown.direction, "WAIT");
  assert.ok(timeframeUnknown.rejectionReasons.some(reason => reason.includes("5m, 15m, 1h")));
});

test("central system status is derived from analysis and verified Demo contract events", () => {
  const evaluate = readFileSync(join(process.cwd(), "src/app/api/analysis/evaluate/route.ts"), "utf8");
  const contracts = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/route.ts"), "utf8");
  const purchase = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/[id]/purchase/route.ts"), "utf8");
  const close = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/[id]/close/route.ts"), "utf8");
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  assert.match(evaluate, /decision\.direction === "WAIT" \? "WAITING_FOR_OPPORTUNITY" : "OPPORTUNITY_DETECTED"/);
  assert.match(contracts, /openTrade \? "MONITORING_CONTRACT"/);
  assert.match(contracts, /proposal \? "AWAITING_CONFIRMATION"/);
  assert.match(contracts, /recentlySettled \? "RECORDING_SETTLEMENT"/);
  assert.match(purchase, /centralSystemStatus\("MONITORING_CONTRACT"/);
  assert.match(close, /centralSystemStatus\("RECORDING_SETTLEMENT"/);
  assert.match(terminal, /systemStatus\.state\.replaceAll\("_", " "\)/);
});

test("visual checks distinguish uncertain readings from verified mismatches", () => {
  const visual = { chartVisible: true, marketSymbol: "R_50", timeframeSeconds: 60, visiblePrice: 100, visibleStake: 1, visibleCurrency: "USD", accountMode: "DEMO" as const, chartTrend: "UP" as const, candlePattern: "bullish engulfing", confidence: 0.9 };
  const args = { expectedSymbol: "R_50", expectedTimeframe: 60, expectedStake: 1, expectedCurrency: "USD", expectedAccountMode: "DEMO" as const, apiFresh: true, apiPrice: 100, apiDirection: "RISE" as const };
  assert.equal(verifyVisualMarket({ ...args, visual: { ...visual, confidence: 0.4 }, apiPrice: 101 }).overallVerification, "UNKNOWN");
  assert.equal(verifyVisualMarket({ ...args, visual: { ...visual, marketSymbol: "R_100" } }).overallVerification, "DISAGREEMENT");
  assert.equal(verifyVisualMarket({ ...args, visual: { ...visual, visiblePrice: 1000 } }).apiVerification, "DISAGREEMENT");
});


test("Rise/Fall Demo contracts use clock time for proposals and store the selected duration unit", () => {
  const route = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/route.ts"), "utf8");
  const migration = readFileSync(join(process.cwd(), "supabase/migrations/20261205140000_demo_time_based_durations.sql"), "utf8");
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  assert.match(route, /duration: parsed\.data\.durationMinutes, duration_unit: "m"/);
  assert.match(route, /reserve_deriv_demo_contract_timed/);
  assert.match(route, /p_duration_value: parsed\.data\.durationMinutes, p_duration_unit: "m"/);
  assert.match(migration, /add column if not exists duration_value integer/i);
  assert.match(migration, /add column if not exists duration_unit text/i);
  assert.match(migration, /duration_ticks drop not null/i);
  assert.match(terminal, /Contract time<select/);
  assert.match(terminal, /durationMinutes: contractDurationMinutesRef\.current/);
});


test("simplified workspace keeps four destinations and separates dashboard, activity, and settings", () => {
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  const activity = readFileSync(join(process.cwd(), "src/app/activity/page.tsx"), "utf8");
  const settings = readFileSync(join(process.cwd(), "src/components/settings/trading-settings.tsx"), "utf8");
  assert.match(terminal, /Dashboard<\/Link>[\s\S]*Trade<\/Link>[\s\S]*Activity<\/Link>[\s\S]*Settings<\/Link>/);
  assert.match(terminal, /AI MARKET ANALYSIS/);
  assert.match(terminal, /Only broker-confirmed purchases appear as trades/);
  assert.match(terminal, /pageMode === "activity"/);
  assert.match(activity, /pageMode="activity"/);
  assert.doesNotMatch(settings, /\/api\/deriv\/demo\/risk|max_drawdown|Demo risk limits/);
  assert.match(terminal, /trade-order-settings[\s\S]*name="max_drawdown"/);
  assert.match(settings, /Screen observation starts only after browser permission/);
  assert.match(terminal, /Runs only in an armed current Trade page session/);
});

test("drawing toolbar exposes every requested tool with the right click count", () => {
  const mobileStyles = readFileSync(join(process.cwd(), "src/app/chart-tools.css"), "utf8");
  const grouped = DRAWING_GROUPS.flatMap(group => group.tools);
  assert.deepEqual([...new Set(grouped)].sort(), [...DRAWING_TOOLS].sort());
  for (const tool of DRAWING_TOOLS) assert.ok(DRAWING_LABELS[tool].length > 2, `missing tool label: ${tool}`);
  for (const tool of ["horizontal_line", "vertical_line", "horizontal_ray", "support_level", "resistance_level", "stop_level", "target_level"] as DrawingTool[]) assert.equal(drawingPointCount(tool), 1);
  for (const tool of ["triangle", "trend_channel", "parallel_channel", "long_position", "short_position"] as DrawingTool[]) assert.equal(drawingPointCount(tool), 3);
  assert.equal(drawingPointCount("trend_line"), 2);
  assert.equal(drawingPointCount("ruler"), 2);
  assert.match(mobileStyles, /position:fixed;top:50%/);
  assert.match(mobileStyles, /input\[type=color\]\{width:30px;height:30px\}/);
});

test("chart series primitive maps drawing anchors, renders and supports hit tests", () => {
  const primitive = new ChartDrawingPrimitive();
  const chart = { timeScale: () => ({ timeToCoordinate: (epoch: number) => epoch / 10 }) };
  const series = { priceToCoordinate: (price: number) => 200 - price };
  primitive.attached({ chart, series, requestUpdate() {} } as never);
  const samples = DRAWING_TOOLS.map((tool, index) => {
    const count = drawingPointCount(tool);
    const anchors = Array.from({ length: count }, (_, point) => ({ epoch: 1000 + index * 100 + point * 20, price: 100 + index * 5 + point * 10 }));
    return { id: `drawing-${tool}`, tool, anchors, color: "#d6b568", width: 2 as const, lineStyle: "solid" as const, locked: tool === "support_level" } satisfies ChartDrawing;
  });
  for (const sample of samples) {
    primitive.setDrawings([sample]);
    const calls: string[] = [];
    const ctx = new Proxy({}, { get: (_target, key) => (..._args: unknown[]) => { calls.push(String(key)); return undefined; }, set: () => true }) as unknown as CanvasRenderingContext2D;
    primitive.draw(ctx, 600, 300);
    assert.ok(calls.includes("stroke"), `${sample.tool} should render a stroke`);
  }
  primitive.setDrawings([samples.find(item => item.tool === "trend_line")!]);
  assert.equal(primitive.findDrawingAt({ x: 101, y: 95 }), "drawing-trend_line");
  primitive.setDrawings([samples.find(item => item.tool === "support_level")!]);
  assert.equal(primitive.findDrawingAt({ x: 240.1, y: 30 }), "drawing-support_level");
  const offChartTimePrimitive = new ChartDrawingPrimitive();
  offChartTimePrimitive.attached({ chart: { timeScale: () => ({ timeToCoordinate: () => null }) }, series, requestUpdate() {} } as never);
  offChartTimePrimitive.setAutomaticDrawings([{ id: "scan-support", tool: "support_level", anchors: [{ epoch: 9999, price: 120 }], color: "#38c99a", width: 2, lineStyle: "solid", locked: true }]);
  const offChartCalls: string[] = [];
  const offChartContext = new Proxy({}, { get: (_target, key) => (..._args: unknown[]) => { offChartCalls.push(String(key)); return undefined; }, set: () => true }) as unknown as CanvasRenderingContext2D;
  offChartTimePrimitive.draw(offChartContext, 600, 300);
  assert.ok(offChartCalls.includes("stroke"), "horizontal scanner levels render even when their anchor timestamp is outside the loaded chart range");
  const labelPrimitive = new ChartDrawingPrimitive();
  labelPrimitive.attached({ chart, series, requestUpdate() {} } as never);
  labelPrimitive.setAutomaticDrawings([
    { id: "scan-MAJOR_SUPPORT-1", tool: "support_level", anchors: [{ epoch: 1000, price: 120 }], color: "#38c99a", width: 2, lineStyle: "solid", locked: true },
    { id: "scan-MINOR_SUPPORT-2", tool: "support_level", anchors: [{ epoch: 1010, price: 120 }], color: "#73a992", width: 1, lineStyle: "dashed", locked: true },
    { id: "scan-MAJOR_RESISTANCE-3", tool: "resistance_level", anchors: [{ epoch: 1020, price: 120 }], color: "#ef817b", width: 2, lineStyle: "solid", locked: true },
  ]);
  const renderedLabels: { text: string; y: number }[] = [];
  const labelContext = new Proxy({}, { get: (_target, key) => key === "measureText" ? () => ({ width: 40 }) : key === "fillText" ? (text: string, _x: number, y: number) => renderedLabels.push({ text, y }) : () => undefined, set: () => true }) as unknown as CanvasRenderingContext2D;
  labelPrimitive.draw(labelContext, 600, 300);
  assert.deepEqual(renderedLabels.map(item => item.text), ["MAJOR SUPPORT", "MINOR SUPPORT", "MAJOR RESISTANCE"]);
  assert.ok(renderedLabels[1].y - renderedLabels[0].y >= 14 && renderedLabels[2].y - renderedLabels[1].y >= 14, "nearby scanner labels should be stacked with readable spacing");
});

test("saved drawings are user and market scoped, chart anchored, and only contextual for AI", () => {
  const api = readFileSync(join(process.cwd(), "src/app/api/chart/drawings/route.ts"), "utf8");
  const migration = readFileSync(join(process.cwd(), "supabase/migrations/20261206170000_chart_drawings.sql"), "utf8");
  const chart = readFileSync(join(process.cwd(), "src/components/dashboard/deriv-candlestick-chart.tsx"), "utf8");
  const primitive = readFileSync(join(process.cwd(), "src/components/dashboard/chart-drawing-primitive.ts"), "utf8");
  const decision = readFileSync(join(process.cwd(), "src/lib/analysis/decision.ts"), "utf8");
  for (const field of ["user_id", "market_symbol", "drawings"]) assert.ok(api.includes(field));
  assert.match(api, /getClaims\(\)/);
  assert.match(api, /\.eq\("user_id", auth\.userId\)/);
  assert.match(api, /export async function PUT/);
  assert.match(migration, /enable row level security/i);
  assert.match(migration, /auth\.uid\(\) = user_id/i);
  assert.match(chart, /coordinateToTime/);
  assert.match(chart, /coordinateToPrice/);
  assert.match(chart, /timeToCoordinate/);
  assert.match(chart, /priceToCoordinate/);
  assert.match(chart, /subscribeClick/);
  assert.match(chart, /pointermove/);
  assert.match(chart, /undoDrawing/);
  assert.match(chart, /redoDrawing/);
  assert.match(chart, /drawingsHidden/);
  assert.match(chart, /locked/);
  assert.match(chart, /api\/chart\/drawings/);
  assert.match(primitive, /implements ISeriesPrimitive/);
  assert.match(primitive, /automaticLabel/);
  assert.match(primitive, /scan-entry-\(RISE\|FALL\)/);
  assert.match(primitive, /ENTRY · \$\{entry\[2\]\}M/);
  assert.match(primitive, /useMediaCoordinateSpace/);
  assert.match(decision, /USER_PROVIDED_UNVERIFIED/);
});

test("AI annotation context filters to user levels and never marks them as verified market data", () => {
  const values = readUserMarketAnnotations([
    { id: "support", tool: "support_level", anchors: [{ epoch: 1700000000, price: 100 }] },
    { id: "entry", tool: "entry_zone", anchors: [{ epoch: 1700000000, price: 101 }, { epoch: 1700000060, price: 102 }] },
    { id: "freehand", tool: "trend_line", anchors: [{ epoch: 1700000000, price: 100 }, { epoch: 1700000060, price: 102 }] },
    { id: "invalid", tool: "target_level", anchors: [{ epoch: 0, price: -1 }] },
  ]);
  assert.deepEqual(values.map(value => value.id), ["support", "entry"]);
  const { ticks, candles } = fixture();
  const analysis = analyzeMarketData({ ticks, candles });
  const decision = createCentralDecision({
    analysis, market: "R_100", timeframeSeconds: 60, evaluatedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 30000).toISOString(),
    apiVerification: "VERIFIED", visualVerification: "NOT_SHARED", performance: { availability: "VERIFIED", resolvedDirectionalSignals: 0, correctDirectionalSignals: 0, directionalHitRate: null, confidenceCalibrationAvailable: false },
    risk: { level: analysis.risk, tradingEnabled: false, emergencyStop: true, maxStake: 1, dailyLossLimit: 5, maxOpenContracts: 1, sessionLimits: "ENFORCED_BY_DERIV_DEMO_RISK_ENGINE" },
    userAnnotations: values,
  });
  assert.equal(decision.direction, analysis.direction);
  assert.equal(decision.userAnnotations[0].verification, "USER_PROVIDED_UNVERIFIED");
  assert.ok(decision.supportingEvidence.some(item => item.includes("contextual and unverified")));
});

test("market scanner derives price levels and chart coordinates from verified candle observations", () => {
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  const { ticks, candles } = fixture();
  const analysis = analyzeMarketData({ ticks, candles });
  const scan = scanMarketStructure({ market: "R_100", timeframeSeconds: 60, ticks, candles, analysis, centralDirection: "WAIT", timeframeAligned: false });
  assert.ok(scan);
  assert.equal(scan.market, "R_100");
  assert.equal(scan.currentPrice, ticks.at(-1)?.quote);
  assert.ok(scan.drawings.length > 0);
  for (const drawing of scan.drawings) {
    assert.ok(drawing.anchors.every(anchor => candles.some(candle => candle.epoch === anchor.epoch) || anchor.epoch === ticks.at(-1)?.epoch));
    assert.equal(drawing.locked, true);
  }
  for (const drawing of scan.drawings.filter(item => /^scan-(RISE|FALL)-(zone|confirmation|invalidation|target)-/.test(item.id))) {
    assert.ok(drawing.anchors.every(anchor => candles.some(candle => candle.epoch === anchor.epoch)), `${drawing.id} must use chart candle timestamps`);
  }
  assert.ok(["POTENTIAL", "APPROACHING", "CONFIRMATION_PENDING", "RETEST_PENDING", "WAIT", "EXPIRED", "INVALIDATED"].includes(scan.setups.RISE.status));
  assert.ok(scan.findings.some(item => item.includes("support")));
  assert.match(terminal, /scanner-forecast/);
  assert.match(terminal, /AI MARKET REPORT/);
  assert.doesNotMatch(terminal, /scanner-stages/);
});

test("a swing setup that price has left is RETEST_PENDING and cannot authorize a quote", () => {
  const candles: CandleObservation[] = Array.from({ length: 80 }, (_, index) => {
    const open = 100 + Math.sin(index * 0.48) * 2;
    const close = 100 + Math.sin((index + 1) * 0.48) * 2;
    return { epoch: 1_700_000_000 + index * 60, open, high: Math.max(open, close) + 0.2, low: Math.min(open, close) - 0.2, close };
  });
  const ticks = Array.from({ length: 60 }, (_, index) => ({ quote: 99 + index * 0.001, epoch: 1_700_004_700 + index }));
  const analysis = analyzeMarketData({ ticks, candles });
  const scan = scanMarketStructure({ market: "R_100", timeframeSeconds: 60, ticks, candles, analysis, centralDirection: "WAIT", timeframeAligned: false });
  assert.ok(scan);
  assert.equal(scan.setups.FALL.status, "RETEST_PENDING");
  assert.match(scan.setups.FALL.reason, /moved away from the fall swing reference/i);
  assert.match(scan.setups.FALL.reason, /retest is not required/i);
  assert.equal(authorizeTradeDirection({ decision: "WAIT", requested: "FALL", entryStatus: scan.setups.FALL.status, fresh: true, dataVerified: true, risk: "low" }), false);
});

test("market scanner confirms bounded continuation entries when trend alignment is verified", () => {
  const candles: CandleObservation[] = [];
  let price = 100;
  for (let i = 0; i < 50; i++) {
    const open = price;
    price += 0.06;
    candles.push({ epoch: 1_700_000_000 + i * 60, open, high: price + 0.005, low: open - 0.005, close: price });
  }
  const ticks: TickObservation[] = Array.from({ length: 60 }, (_, i) => ({ quote: 102.5 + i * 0.01, epoch: 1_700_000_000 + i }));
  const raw = analyzeMarketData({ ticks, candles });
  const analysis = { ...raw, direction: "RISE" as const, risk: "low" as const, emaFast: ticks.at(-1)!.quote, emaSlow: ticks.at(-1)!.quote - 0.2, momentumBps: 0.1 };
  const scan = scanMarketStructure({ market: "R_100", timeframeSeconds: 60, durationMinutes: 5, ticks, candles, analysis, centralDirection: "RISE", timeframeAligned: true, now: ticks.at(-1)!.epoch });
  assert.ok(scan);
  assert.equal(scan.durationMinutes, 5);
  assert.equal(scan.setups.RISE.status, "CONFIRMED");
  assert.match(scan.setups.RISE.trigger, /Current-quote rise forecast/);
  assert.equal(scan.setups.RISE.expiresAt - scan.scannedAt, 300);
  assert.ok((scan.setups.RISE.qualityScore ?? 0) > 0);
  assert.ok((scan.setups.RISE.riskReward ?? 0) > 0);
  assert.ok(scan.findings.some(item => item.includes("not a probability")));
});

test("market scanner confirms a live continuation outside the EMA zone without using underlying-price R/R as a fixed-contract gate", () => {
  const candles: CandleObservation[] = [];
  let price = 100;
  for (let i = 0; i < 50; i++) {
    const open = price;
    price += 0.06;
    candles.push({ epoch: 1_700_000_000 + i * 60, open, high: price + 0.005, low: open - 0.005, close: price });
  }
  const ticks: TickObservation[] = Array.from({ length: 60 }, (_, i) => ({ quote: 102.5 + i * 0.01, epoch: 1_700_000_000 + i }));
  candles[46] = { ...candles[46], high: ticks.at(-1)!.quote + 0.01 };
  candles[49] = { ...candles[49], open: candles[49].close, close: candles[49].close - 0.005 };
  const raw = analyzeMarketData({ ticks, candles });
  const atr = raw.atr ?? 0.1;
  const current = ticks.at(-1)!.quote;
  const analysis = { ...raw, direction: "RISE" as const, risk: "low" as const, emaFast: current - atr * 0.4, emaSlow: current - atr * 0.6, momentumBps: 0.1 };
  const scan = scanMarketStructure({ market: "R_100", timeframeSeconds: 60, durationMinutes: 5, ticks, candles, analysis, centralDirection: "RISE", timeframeAligned: true, now: ticks.at(-1)!.epoch });
  assert.ok(scan);
  const setup = scan.setups.RISE;
  assert.equal(setup.status, "CONFIRMED");
  assert.ok(setup.entryLow !== null && setup.entryLow <= current);
  assert.ok(setup.entryHigh !== null && setup.entryHigh >= current);
  assert.ok(setup.invalidationPrice !== null && setup.invalidationPrice < current);
  assert.ok(setup.targetPrice !== null && setup.targetPrice > current);
  assert.ok((setup.currentRiskReward ?? 2) > 0 && (setup.currentRiskReward ?? 2) < 1.5);
  assert.match(setup.trigger, /Current-quote rise forecast/);

  const opposingCandles = [...candles];
  opposingCandles[49] = { ...opposingCandles[49], open: 103, high: 103.01, low: 102.65, close: 102.7 };
  const opposed = scanMarketStructure({ market: "R_100", timeframeSeconds: 60, durationMinutes: 5, ticks, candles: opposingCandles, analysis, centralDirection: "RISE", timeframeAligned: true, now: ticks.at(-1)!.epoch });
  assert.ok(opposed);
  assert.notEqual(opposed.setups.RISE.status, "CONFIRMED");
});

test("market structure identifies price imbalance and liquidity sweeps without inventing volume", () => {
  const candles: CandleObservation[] = Array.from({ length: 20 }, (_, index) => {
    const price = 100 + (index % 4) * 0.1;
    return { epoch: 1_700_000_000 + index * 60, open: price, high: price + 0.15, low: price - 0.15, close: price + 0.03 };
  });
  candles[17] = { ...candles[17], high: 100.2 };
  candles[18] = { ...candles[18], high: 100.5, low: 99.9 };
  candles[19] = { ...candles[19], open: 100.7, high: 101.5, low: 101, close: 101.3 };
  const imbalance = analyzeMarketStructure(candles, 0.5);
  assert.ok(imbalance.zones.some(zone => zone.kind === "FVG" && zone.direction === "RISE"));

  candles[15] = { ...candles[15], high: 102, low: 99.8, close: 100.2 };
  candles[18] = { ...candles[18], high: 101, low: 99.9, close: 100.1 };
  candles[19] = { ...candles[19], open: 100.2, high: 102.5, low: 99.9, close: 101.8 };
  const sweep = analyzeMarketStructure(candles, 0.5);
  assert.equal(sweep.sweep, "BUY_SIDE");

  const declining: CandleObservation[] = Array.from({ length: 20 }, (_, index) => {
    const price = 110 - index * 0.15;
    return { epoch: 1_700_100_000 + index * 60, open: price, high: price + 0.1, low: price - 0.1, close: price };
  });
  declining[3] = { ...declining[3], high: 111 };
  declining[8] = { ...declining[8], high: 110 };
  declining[13] = { ...declining[13], high: 109 };
  declining[5] = { ...declining[5], low: 107 };
  declining[10] = { ...declining[10], low: 105 };
  declining[15] = { ...declining[15], low: 103 };
  declining[18] = { ...declining[18], open: 108, high: 108.1, low: 107.7, close: 107.8 };
  declining[19] = { ...declining[19], open: 110, high: 112.2, low: 109.9, close: 112 };
  const choch = analyzeMarketStructure(declining, 1);
  assert.equal(choch.priorTrend, "BEARISH");
  assert.equal(choch.break, "BULLISH_CHOCH");
  assert.ok(choch.breakPrice !== null && choch.breakEpoch !== null);
  assert.ok(choch.zones.some(zone => zone.kind === "ORDER_BLOCK" && zone.direction === "RISE"));

  const equalLevels: CandleObservation[] = Array.from({ length: 35 }, (_, index) => {
    const phase = index % 5;
    const price = 101 + Math.floor(index / 5) * 0.01;
    return { epoch: 1_700_200_000 + index * 60, open: price, high: phase === 2 ? 102 : price + 0.1, low: phase === 4 ? 99 : price - 0.1, close: price };
  });
  const clustered = analyzeMarketStructure(equalLevels, 1);
  assert.ok(clustered.liquidity.some(level => level.direction === "FALL" && level.touches >= 2));
  assert.ok(clustered.liquidity.some(level => level.direction === "RISE" && level.touches >= 2));
});

test("end-to-end verified trend inputs produce bounded RISE and FALL entries without RSI-only WAIT vetoes", () => {
  for (const sign of [1, -1] as const) {
    const candlesByTimeframe: Record<number, CandleObservation[]> = {};
    for (const timeframe of [60, 300, 900, 3600]) {
      const candles: CandleObservation[] = [];
      let price = 100;
      for (let index = 0; index < 80; index++) {
        const open = price;
        price += sign * 0.05;
        candles.push({ epoch: 1_700_000_000 + index * timeframe, open, high: Math.max(open, price) + 0.01, low: Math.min(open, price) - 0.01, close: price });
      }
      candlesByTimeframe[timeframe] = candles;
    }

    const primaryCandles = candlesByTimeframe[60];
    const lastCandle = primaryCandles.at(-1)!;
    const preliminaryTicks = Array.from({ length: 120 }, (_, index) => ({ quote: lastCandle.close - sign * 0.15 + index / 119 * sign * 0.15, epoch: lastCandle.epoch - 119 + index }));
    const preliminary = analyzeMarketData({ ticks: preliminaryTicks, candles: primaryCandles });
    assert.ok(preliminary.emaFast !== null);
    const ticks = Array.from({ length: 120 }, (_, index) => ({ quote: preliminary.emaFast! - sign * 0.015 + index / 119 * sign * 0.015, epoch: lastCandle.epoch - 119 + index }));
    const timeframeRows = Object.entries(candlesByTimeframe).map(([timeframeSeconds, candles]) => ({ timeframeSeconds: Number(timeframeSeconds), analysis: analyzeMarketData({ ticks, candles }) }));
    const analysis = timeframeRows.find(row => row.timeframeSeconds === 60)!.analysis;
    const relevantRows = timeframeRows.filter(row => row.timeframeSeconds !== 60 && row.timeframeSeconds <= 900);
    const timeframeTrends = relevantRows.flatMap(row => {
      const item = row.analysis;
      if (item.emaFast === null || item.emaSlow === null || item.ema50 === null || item.macd === null || item.macdSignal === null) return [];
      const rising = item.emaFast > item.emaSlow && item.emaSlow > item.ema50 && item.macd > item.macdSignal;
      const falling = item.emaFast < item.emaSlow && item.emaSlow < item.ema50 && item.macd < item.macdSignal;
      return rising || falling ? [{ timeframeSeconds: row.timeframeSeconds, direction: rising ? "RISE" as const : "FALL" as const }] : [];
    });
    const alignedTimeframes = timeframeTrends.filter(item => item.direction === analysis.direction).map(item => item.timeframeSeconds);
    const conflictTimeframes = timeframeTrends.filter(item => item.direction !== analysis.direction).map(item => item.timeframeSeconds);
    const unavailableTimeframes = relevantRows.map(item => item.timeframeSeconds).filter(value => !timeframeTrends.some(item => item.timeframeSeconds === value));
    const timeframeConfirmation = { status: analysis.direction === "WAIT" || conflictTimeframes.length > alignedTimeframes.length ? conflictTimeframes.length > alignedTimeframes.length ? "CONFLICT" as const : "INSUFFICIENT" as const : alignedTimeframes.length >= Math.ceil(timeframeTrends.length / 2) ? "ALIGNED" as const : "INSUFFICIENT" as const, alignedTimeframes, conflictTimeframes, unavailableTimeframes };
    const direction = sign > 0 ? "RISE" : "FALL";
    assert.equal(analysis.direction, direction, `sustained ${direction} pressure should not be suppressed by RSI ${analysis.rsi14}`);
    assert.equal(timeframeConfirmation.status, "ALIGNED");

    const decision = createCentralDecision({
      analysis, market: "R_100", timeframeSeconds: 60, evaluatedAt: new Date(lastCandle.epoch * 1000).toISOString(),
      expiresAt: new Date((lastCandle.epoch + 45) * 1000).toISOString(), apiVerification: "VERIFIED", visualVerification: "NOT_SHARED",
      timeframeConfirmation,
      performance: { availability: "UNKNOWN", resolvedDirectionalSignals: 0, correctDirectionalSignals: 0, directionalHitRate: null, confidenceCalibrationAvailable: false },
      risk: { level: analysis.risk, tradingEnabled: true, emergencyStop: false, maxStake: 2, dailyLossLimit: 20, maxOpenContracts: 1, sessionLimits: "ENFORCED_BY_DERIV_DEMO_RISK_ENGINE" },
    });
    const marketScan = scanMarketStructure({ market: "R_100", timeframeSeconds: 60, durationMinutes: 5, ticks, candles: primaryCandles, analysis, centralDirection: decision.direction, timeframeAligned: timeframeConfirmation.status === "ALIGNED", now: ticks.at(-1)!.epoch });
    assert.ok(marketScan);
    const setup = marketScan.setups[direction];
    assert.equal(setup.status, "CONFIRMED");
    assert.ok(setup.entryLow !== null && setup.entryHigh !== null && setup.invalidationPrice !== null && setup.targetPrice !== null);
    assert.equal(requireConfirmedEntry(decision, setup).direction, direction);
    assert.equal(authorizeTradeDirection({ decision: direction, requested: direction, entryStatus: setup.status, fresh: true, dataVerified: true, risk: analysis.risk }), true);
  }
});

test("scanner outcome learning uses only observations after the scan timestamp", () => {
  const setup = { direction: "RISE" as const, status: "CONFIRMED" as const, entryLow: 100, entryHigh: 101, confirmationPrice: 100.5, invalidationPrice: 98, targetPrice: 104, trigger: "test", reason: "test", expiresAt: 160 };
  const outcome = evaluateSetupOutcome(setup, [{ epoch: 99, quote: 104 }, { epoch: 101, quote: 100.5 }, { epoch: 102, quote: 104 }], 100);
  assert.equal(outcome?.outcome, "SUCCEEDED");
  assert.equal(outcome?.entryReached, true);
  assert.equal(evaluateSetupOutcome(setup, [{ epoch: 100, quote: 104 }, { epoch: 110, quote: 103 }], 100), null);
});

test("Trade monitoring repeats verified scans and submits the selected stake directly", () => {
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  const evaluation = readFileSync(join(process.cwd(), "src/app/api/analysis/evaluate/route.ts"), "utf8");
  const migration = readFileSync(join(process.cwd(), "supabase/migrations/20261206180000_market_scanner.sql"), "utf8");
  assert.match(terminal, /setInterval\(\(\) => void run\(\), 15_000\)/);
  assert.match(terminal, /pageMode !== "trade" \|\| status !== "connected"/);
  assert.match(terminal, /scanInFlightRef\.current/);
  assert.doesNotMatch(terminal, /MONITOR FOR ENTRY|ENABLE ENTRY ALERTS|scanner-monitor-button/);
  assert.match(terminal, /REVIEW ENTRY/);
  assert.match(terminal, /intent: "purchase"/);
  assert.doesNotMatch(terminal, /confirmDemoPurchase|CONFIRM DEMO/);
  assert.match(terminal, /entrySetup\.expiresAt > Date\.now\(\) \/ 1000/);
  assert.match(terminal, /const completedPlanDrawings = visibleScan\?\.structure\?\.drawings\.filter/);
  assert.match(terminal, /trade\.status === "won" \|\| trade\.status === "sold"\).*Number\(trade\.profit_loss\) > 0/);
  assert.match(terminal, /const chartAutomaticDrawings = \[\.\.\.completedPlanDrawings, \.\.\.currentEntryDrawing\]/);
  assert.match(terminal, /const visibleScan = scanResult\?\.symbol === symbol && scanResult\.timeframe === timeframe && scanResult\.structure \? scanResult : null/);
  assert.match(terminal, /forecastEntryDrawing\?\.context\.startsWith\(`\$\{symbol\}\|\$\{timeframe\}\|`\)/);
  assert.match(terminal, /automaticDrawings=\{chartAutomaticDrawings\}/);
  assert.match(evaluation, /fetchDerivMultiTimeframeData/);
  assert.match(evaluation, /scanMarketStructure/);
  assert.match(evaluation, /market_scans/);
  assert.match(migration, /enable row level security/i);
  assert.match(migration, /auth\.uid\(\) = user_id/i);
});

test("live dashboard avoids overlapping background evaluation and stale scan results", () => {
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  const evaluate = readFileSync(join(process.cwd(), "src/app/api/analysis/evaluate/route.ts"), "utf8");
  assert.match(terminal, /pageModeRef\.current !== "trade"/);
  assert.match(terminal, /point\.epoch - lastBackgroundAnalysisEpochRef\.current >= 30/);
  assert.match(terminal, /backgroundAnalysisInFlightRef\.current/);
  assert.match(terminal, /symbol !== symbolRef\.current \|\| timeframe !== timeframeRef\.current \|\| contractDurationMinutes !== contractDurationMinutesRef\.current/);
  assert.equal((terminal.match(/setInterval\(\(\) => void run\(\), 15_000\)/g) ?? []).length, 1, "Trade mode should have a single automatic scan timer");
  assert.match(evaluate, /tick\.epoch > storedThroughEpoch/);
  assert.match(evaluate, /c\.epoch > \(latestStoredCandle\.get/);
  assert.match(evaluate, /tickRows\.length \? await admin\.from\("market_snapshots"\)\.upsert/);
});

test("workspace data sync runs every minute and catches up when the app resumes", () => {
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  const tradeLayout = readFileSync(join(process.cwd(), "src/app/trade-layout.css"), "utf8");
  const dashboardLayout = readFileSync(join(process.cwd(), "src/app/dashboard-redesign.css"), "utf8");
  assert.match(terminal, /setInterval\(\(\) => \{ void syncWorkspace\(\); \}, 60_000\)/);
  assert.match(terminal, /document\.addEventListener\("visibilitychange", resumeSync\)/);
  assert.match(terminal, /window\.addEventListener\("focus", resumeSync\)/);
  assert.match(terminal, /loadDemo\(\)[\s\S]*loadSignalHistory\(market\)[\s\S]*loadJournal\(market\)[\s\S]*flushMarketHistory\(\)/);
  assert.match(tradeLayout, /max-width:430px/);
  assert.match(tradeLayout, /min-width:761px\) and \(max-width:900px\)/);
  assert.match(dashboardLayout, /min-width:761px\) and \(max-width:900px\)/);
});

test("Rise/Fall calibration uses matured non-overlapping outcomes and payout-aware EV", () => {
  const outcomes = Array.from({ length: 40 }, (_, index) => ({
    direction: "RISE" as const,
    outcome: index % 4 === 0 ? "loss" as const : "win" as const,
    evaluatedEpoch: 1_000 + index * 60,
  }));
  const rates = estimateEmpiricalDirectionalRates(outcomes, 1, 1_000 + 50 * 60);
  assert.equal(rates.RISE.samples, 40);
  assert.equal(rates.RISE.calibrated, true);
  assert.equal(rates.RISE.wins, 30);
  assert.equal(rates.FALL.calibrated, false);
  const payout = evaluateFixedPayoutExpectedValue({ probabilityLowerBound: rates.RISE.lowerBound95!, stake: 1, payout: 2 });
  assert.ok(payout);
  assert.equal(payout.breakEvenProbability, 0.5);
  assert.equal(payout.positive, true);
  const tooFew = estimateEmpiricalDirectionalRates(outcomes.slice(0, 12), 1, 1_000 + 50 * 60);
  assert.equal(tooFew.RISE.probability, null);
  assert.equal(evaluateFixedPayoutExpectedValue({ probabilityLowerBound: 0.4, stake: 1, payout: 2 })?.positive, false);
  const nonOverlapping = estimateEmpiricalDirectionalRates(outcomes, 5, 1_000 + 50 * 60);
  assert.equal(nonOverlapping.RISE.samples, 8);
  const evaluationRoute = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/route.ts"), "utf8");
  const purchaseRoute = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/[id]/purchase/route.ts"), "utf8");
  assert.match(evaluationRoute, /payoutAnalysis\?\.positive/);
  assert.match(purchaseRoute, /!ev\?\.positive/);
});

test("Trade bias and entry are distinguished and reversal exits match the open contract", () => {
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  const tradeList = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/route.ts"), "utf8");
  const tradeStatus = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/[id]/route.ts"), "utf8");
  const closeRoute = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/[id]/close/route.ts"), "utf8");
  assert.match(terminal, /MARKET BIAS .* ENTRY STATUS/);
  assert.match(terminal, /scanResult\.durationMinutes === Number\(trade\.duration_value\)/);
  assert.match(terminal, /scanResult\.timeframe === trade\.signal_timeframe_seconds/);
  assert.match(terminal, /scanResult\.structure\?\.setups\[oppositeDirection\]\.status === "CONFIRMED"/);
  assert.match(terminal, /reversalScan && isDerivFlag\(contract\.is_valid_to_sell\)/);
  assert.match(tradeList, /signal_timeframe_seconds/);
  assert.match(tradeStatus, /is_valid_to_sell: isDerivFlag\(contract\.is_valid_to_sell\)/);
  assert.match(closeRoute, /!isDerivFlag\(before\.is_valid_to_sell\)/);
});
