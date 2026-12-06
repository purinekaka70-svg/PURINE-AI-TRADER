import { analyzeAcrossTimeframes } from "@/lib/analysis/central-engine";
import { createCentralDecision, requireConfirmedEntry, type CentralDecision, type PerformanceContext, type RiskContext } from "@/lib/analysis/decision";
import type { CandleObservation, Direction, TickObservation } from "@/lib/analysis/engine";
import { scanMarketStructure, type MarketScan } from "@/lib/analysis/market-scanner";
import { fetchDerivMultiTimeframeData } from "@/lib/deriv/public-market";

export type VerifiedMarketData = { ticks: TickObservation[]; candlesByTimeframe: Record<number, CandleObservation[]> };
export type AuthoritativeMarketResult = { analysis: ReturnType<typeof analyzeAcrossTimeframes>["analysis"]; timeframeAnalyses: ReturnType<typeof analyzeAcrossTimeframes>["timeframeAnalyses"]; timeframeConfirmation: ReturnType<typeof analyzeAcrossTimeframes>["timeframeConfirmation"]; decision: CentralDecision; marketScan: MarketScan | null; currentPrice: number; dataTimestamp: number };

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
  const candles = input.data.candlesByTimeframe[input.timeframeSeconds] ?? [];
  if (!latest || candles.length < 20) return null;
  const { analysis, timeframeAnalyses, timeframeConfirmation } = analyzeAcrossTimeframes({ ticks: input.data.ticks, candlesByTimeframe: input.data.candlesByTimeframe, primaryTimeframe: input.timeframeSeconds, contractDurationMinutes: input.durationMinutes, historicalTicks: input.historicalTicks });
  const evaluatedAt = input.evaluatedAt ?? new Date(latest.epoch * 1000).toISOString();
  const provisional = createCentralDecision({
    analysis, market: input.market, timeframeSeconds: input.timeframeSeconds, evaluatedAt,
    expiresAt: new Date((latest.epoch + 45) * 1000).toISOString(), apiVerification: "VERIFIED", visualVerification: "NOT_SHARED",
    timeframeConfirmation, performance: input.performance ?? unknownPerformance, risk: input.risk ?? unknownRisk(analysis.risk), userAnnotations: input.userAnnotations,
  });
  const marketScan = scanMarketStructure({ market: input.market, timeframeSeconds: input.timeframeSeconds, durationMinutes: input.durationMinutes, ticks: input.data.ticks, candles, analysis, centralDirection: provisional.direction, timeframeAligned: timeframeConfirmation.status === "ALIGNED", analyzedTimeframes: Object.keys(input.data.candlesByTimeframe).map(Number).filter(value => (input.data.candlesByTimeframe[value]?.length ?? 0) > 0), now: latest.epoch });
  const setup = provisional.direction === "RISE" || provisional.direction === "FALL" ? marketScan?.setups[provisional.direction] ?? null : null;
  const decision = requireConfirmedEntry(provisional, setup);
  const finalAnalysis = { ...analysis, direction: decision.direction, evidenceScore: decision.direction === "WAIT" ? 0 : analysis.evidenceScore, rejectionReasons: decision.rejectionReasons, explanation: decision.explanation };
  return { analysis: finalAnalysis, timeframeAnalyses, timeframeConfirmation, decision, marketScan, currentPrice: latest.quote, dataTimestamp: latest.epoch };
}

export async function fetchAuthoritativeDerivDecision(market: string, timeframeSeconds: number, durationMinutes = 1, nowMs = Date.now()) {
  const timeframes = [...new Set([60, 300, 900, 3600, timeframeSeconds])];
  const data = await fetchDerivMultiTimeframeData(market, timeframes, 120, 500);
  const result = decideVerifiedMarket({ market, marketName: market, timeframeSeconds, durationMinutes, data });
  const now = Math.floor(nowMs / 1000);
  const latest = data.ticks.at(-1);
  const latestCandle = data.candlesByTimeframe[timeframeSeconds]?.at(-1);
  if (!result || !latest || !latestCandle || data.ticks.length < 40 || (data.candlesByTimeframe[timeframeSeconds]?.length ?? 0) < 30) throw new Error("Deriv did not return enough current tick and candle data.");
  if (latest.epoch > now + 5 || now - latest.epoch > 30 || latestCandle.epoch > now + 5 || now - latestCandle.epoch > timeframeSeconds * 2 + 60) throw new Error("Deriv live data is stale.");
  return { ...result, data };
}

export function decisionMatchesSignal(decision: Direction, signal: Direction, entryConfirmed: boolean) {
  return decision !== "WAIT" && decision === signal && entryConfirmed;
}
