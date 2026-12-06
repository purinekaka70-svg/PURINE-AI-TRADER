import { analyzeAcrossTimeframes, blockConflictingTimeframeDecision, inferShortTermBias } from "@/lib/analysis/central-engine";
import { createCentralDecision, promoteConfirmedBiasEntry, requireConfirmedEntry, type CentralDecision, type PerformanceContext, type RiskContext } from "@/lib/analysis/decision";
import type { CandleObservation, Direction, TickObservation } from "@/lib/analysis/engine";
import { scanMarketStructure, type MarketScan } from "@/lib/analysis/market-scanner";
import { fetchDerivMultiTimeframeData } from "@/lib/deriv/public-market";

export type VerifiedMarketData = { ticks: TickObservation[]; candlesByTimeframe: Record<number, CandleObservation[]> };
export type AuthoritativeMarketResult = { analysis: ReturnType<typeof analyzeAcrossTimeframes>["analysis"]; timeframeAnalyses: ReturnType<typeof analyzeAcrossTimeframes>["timeframeAnalyses"]; closedCandlesByTimeframe: ReturnType<typeof analyzeAcrossTimeframes>["closedCandlesByTimeframe"]; timeframeConfirmation: ReturnType<typeof analyzeAcrossTimeframes>["timeframeConfirmation"]; chartTimeframeBias: Direction; contractForecastBias: Direction; decision: CentralDecision; marketScan: MarketScan | null; currentPrice: number; dataTimestamp: number };

const unknownPerformance: PerformanceContext = { availability: "UNKNOWN", resolvedDirectionalSignals: 0, correctDirectionalSignals: 0, directionalHitRate: null, confidenceCalibrationAvailable: false };
function unknownRisk(level: RiskContext["level"]): RiskContext {
  return { level, tradingEnabled: null, emergencyStop: null, maxStake: null, dailyLossLimit: null, maxOpenContracts: null, sessionLimits: "ENFORCED_BY_DERIV_DEMO_RISK_ENGINE" };
}

export function decideVerifiedMarket(input: {
  market: string;
  marketName: string;
  timeframeSeconds: number;
  durationMinutes?: number;
  data: VerifiedMarketData;
  evaluatedAt?: string;
  historicalTicks?: TickObservation[];
  performance?: PerformanceContext;
  risk?: RiskContext;
  userAnnotations?: Parameters<typeof createCentralDecision>[0]["userAnnotations"];
}): AuthoritativeMarketResult | null {
  const latest = input.data.ticks.at(-1);
  if (!latest) return null;
  const { analysis, timeframeAnalyses, timeframeConfirmation, closedCandlesByTimeframe, forecastTimeframeSeconds } = analyzeAcrossTimeframes({ ticks: input.data.ticks, candlesByTimeframe: input.data.candlesByTimeframe, primaryTimeframe: input.timeframeSeconds, contractDurationMinutes: input.durationMinutes, historicalTicks: input.historicalTicks });
  const candles = closedCandlesByTimeframe[input.timeframeSeconds] ?? [];
  if (candles.length < 20) return null;
  const evaluatedAt = input.evaluatedAt ?? new Date(latest.epoch * 1000).toISOString();
  const provisional = createCentralDecision({
    analysis, market: input.market, timeframeSeconds: input.timeframeSeconds, evaluatedAt,
    expiresAt: new Date((latest.epoch + 45) * 1000).toISOString(), apiVerification: "VERIFIED", visualVerification: "NOT_SHARED",
    timeframeConfirmation, performance: input.performance ?? unknownPerformance, risk: input.risk ?? unknownRisk(analysis.risk), userAnnotations: input.userAnnotations,
  });
  const contractForecastBias = inferShortTermBias(analysis);
  const chartAnalysis = timeframeAnalyses.find(item => item.timeframeSeconds === input.timeframeSeconds)?.analysis ?? analysis;
  const chartTimeframeBias = inferShortTermBias(chartAnalysis);
  const timeframeConflict = chartTimeframeBias !== "WAIT" && contractForecastBias !== "WAIT" && chartTimeframeBias !== contractForecastBias;
  const scanDirection = timeframeConflict ? chartTimeframeBias : provisional.direction === "WAIT" ? contractForecastBias : provisional.direction;
  const timeframeAllowsEntry = timeframeConfirmation.status === "ALIGNED" || timeframeConfirmation.status === "NEUTRAL";
  const marketScan = scanMarketStructure({ market: input.market, timeframeSeconds: input.timeframeSeconds, forecastTimeframeSeconds, durationMinutes: input.durationMinutes, ticks: input.data.ticks, candles, analysis, centralDirection: scanDirection, timeframeAligned: timeframeConfirmation.status === "ALIGNED", timeframeAllowsEntry, analyzedTimeframes: Object.keys(closedCandlesByTimeframe).map(Number).filter(value => (closedCandlesByTimeframe[value]?.length ?? 0) > 0), now: latest.epoch });
  const setup = scanDirection === "RISE" || scanDirection === "FALL" ? marketScan?.setups[scanDirection] ?? null : null;
  const biasConfirmed = promoteConfirmedBiasEntry(provisional, scanDirection, setup);
  const entryDecision = requireConfirmedEntry(biasConfirmed, biasConfirmed.direction === "RISE" || biasConfirmed.direction === "FALL" ? marketScan?.setups[biasConfirmed.direction] ?? null : null);
  const decision = blockConflictingTimeframeDecision({ decision: entryDecision, chartBias: chartTimeframeBias, contractBias: contractForecastBias, chartTimeframeSeconds: input.timeframeSeconds, forecastTimeframeSeconds });
  const finalAnalysis = { ...analysis, direction: decision.direction, evidenceScore: decision.direction === "WAIT" ? 0 : analysis.evidenceScore, rejectionReasons: decision.rejectionReasons, explanation: decision.explanation };
  return { analysis: finalAnalysis, timeframeAnalyses, closedCandlesByTimeframe, timeframeConfirmation, chartTimeframeBias, contractForecastBias, decision, marketScan, currentPrice: latest.quote, dataTimestamp: latest.epoch };
}

export async function fetchAuthoritativeDerivDecision(market: string, timeframeSeconds: number, durationMinutes = 1, nowMs = Date.now()) {
  const timeframes = [...new Set([60, 300, 900, 3600, timeframeSeconds])];
  const data = await fetchDerivMultiTimeframeData(market, timeframes, 120, 500);
  const result = decideVerifiedMarket({ market, marketName: market, timeframeSeconds, durationMinutes, data });
  const now = Math.floor(nowMs / 1000);
  const latest = data.ticks.at(-1);
  if (!result || !latest || data.ticks.length < 40) throw new Error("Deriv did not return enough current tick and candle data.");
  const closed = result.closedCandlesByTimeframe[timeframeSeconds] ?? [];
  const latestCandle = closed.at(-1);
  if (!latestCandle || closed.length < 30) throw new Error("Deriv did not return enough fully closed candle data.");
  if (latest.epoch > now + 5 || now - latest.epoch > 30 || latestCandle.epoch > now + 5 || now - latestCandle.epoch > timeframeSeconds * 2 + 60) throw new Error("Deriv live data is stale.");
  return { ...result, data };
}

export function decisionMatchesSignal(decision: Direction, signal: Direction, entryConfirmed: boolean) {
  return decision !== "WAIT" && decision === signal && entryConfirmed;
}
