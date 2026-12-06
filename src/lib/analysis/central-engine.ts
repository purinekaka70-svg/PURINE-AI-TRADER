import { analyzeMarketData, type Analysis, type CandleObservation, type TickObservation } from "./engine.ts";
import type { CentralDecision, TimeframeConfirmation } from "./decision.ts";
import { closedCandlesByTimeframe } from "./candle-completion.ts";
export { readUserMarketAnnotations } from "../chart/drawings.ts";

export function analyzeAcrossTimeframes(input: {
  ticks: TickObservation[];
  candlesByTimeframe: Record<number, CandleObservation[]>;
  primaryTimeframe: number;
  contractDurationMinutes?: number;
  historicalTicks?: TickObservation[];
  asOfEpoch?: number;
}) {
  // Only candles at or below the selected contract horizon can veto an entry.
  // Slower frames remain visible as context, but a 15m trend must not block a
  // 5m Rise/Fall contract by itself.
  const confirmationWindowSeconds = Math.max(input.primaryTimeframe, (input.contractDurationMinutes ?? 1) * 60);
  const asOfEpoch = input.asOfEpoch ?? input.ticks.reduce((latest, tick) => Number.isFinite(tick.epoch) ? Math.max(latest, tick.epoch) : latest, 0);
  const completedCandlesByTimeframe = closedCandlesByTimeframe(input.candlesByTimeframe, asOfEpoch);
  const contractWindowSeconds = (input.contractDurationMinutes ?? 1) * 60;
  const forecastTimeframeSeconds = Object.keys(completedCandlesByTimeframe).map(Number)
    .filter(value => value >= input.primaryTimeframe && value <= contractWindowSeconds && (completedCandlesByTimeframe[value]?.length ?? 0) >= 30)
    .sort((a, b) => b - a)[0] ?? input.primaryTimeframe;
  const timeframeAnalyses = Object.entries(completedCandlesByTimeframe).map(([timeframe, candles]) => ({
    timeframeSeconds: Number(timeframe),
    analysis: analyzeMarketData({ ticks: input.ticks, candles, contractHorizon: Number(timeframe) === forecastTimeframeSeconds, contractHorizonMinutes: Number(timeframe) / 60, ...(Number(timeframe) === input.primaryTimeframe ? { historicalTicks: input.historicalTicks } : {}) }),
  }));
  const analysis = timeframeAnalyses.find(item => item.timeframeSeconds === forecastTimeframeSeconds)?.analysis ?? analyzeMarketData({ ticks: input.ticks, candles: [] });
  // A faster chart may show a pullback during a longer contract. Keep it as
  // context instead of letting it veto the selected contract-horizon forecast.
  const confirmationAnalyses = timeframeAnalyses.filter(item => item.timeframeSeconds > forecastTimeframeSeconds && item.timeframeSeconds <= confirmationWindowSeconds);
  const trends = confirmationAnalyses.flatMap(item => {
    const { emaFast, emaSlow, ema50, macd, macdSignal } = item.analysis;
    if (emaFast === null || emaSlow === null || ema50 === null || macd === null || macdSignal === null) return [];
    const rise = emaFast > emaSlow && emaSlow > ema50 && macd > macdSignal;
    const fall = emaFast < emaSlow && emaSlow < ema50 && macd < macdSignal;
    return rise || fall ? [{ timeframeSeconds: item.timeframeSeconds, direction: rise ? "RISE" as const : "FALL" as const }] : [];
  });
  const referenceDirection = inferShortTermBias(analysis);
  const alignedTimeframes = trends.filter(item => item.direction === referenceDirection).map(item => item.timeframeSeconds);
  const conflictTimeframes = trends.filter(item => item.direction !== referenceDirection).map(item => item.timeframeSeconds);
  const unavailableTimeframes = confirmationAnalyses.map(item => item.timeframeSeconds).filter(value => !trends.some(item => item.timeframeSeconds === value));
  // An unavailable/sideways longer horizon is not a conflict. Require a
  // majority of the horizons that actually produced a direction, and fail
  // closed only when a directional higher-timeframe trend opposes the setup.
  const directionalTimeframes = alignedTimeframes.length + conflictTimeframes.length;
  // Larger horizons often have no clean EMA/MACD trend during a range. Treat
  // those as neutral; a clear opposing majority is the blocking condition.
  const enoughDirectionalEvidence = alignedTimeframes.length >= Math.ceil(directionalTimeframes / 2);
  const timeframeConfirmation: TimeframeConfirmation = referenceDirection === "WAIT"
    ? { status: "INSUFFICIENT", alignedTimeframes, conflictTimeframes: [], unavailableTimeframes, referenceDirection: null }
    : conflictTimeframes.length > alignedTimeframes.length
      ? { status: "CONFLICT", alignedTimeframes, conflictTimeframes, unavailableTimeframes, referenceDirection }
      : directionalTimeframes === 0
        ? { status: "NEUTRAL", alignedTimeframes, conflictTimeframes, unavailableTimeframes, referenceDirection }
        : { status: enoughDirectionalEvidence ? "ALIGNED" : "INSUFFICIENT", alignedTimeframes, conflictTimeframes, unavailableTimeframes, referenceDirection };
  return { analysis, timeframeAnalyses, timeframeConfirmation, closedCandlesByTimeframe: completedCandlesByTimeframe, forecastTimeframeSeconds };
}

/** Keep a real two-of-three short-term bias available while candle structure is pending. */
export function inferShortTermBias(analysis: Pick<Analysis, "direction" | "directionBasis" | "trendBps" | "momentumBps" | "emaFast" | "emaSlow" | "ema50" | "macd" | "macdSignal">): Analysis["direction"] {
  if (analysis.direction !== "WAIT") return analysis.direction;
  if (analysis.directionBasis === "CONTRACT_HORIZON") {
    const horizonSigns = [
      analysis.emaFast !== null && analysis.emaSlow !== null ? Math.sign(analysis.emaFast - analysis.emaSlow) : 0,
      analysis.emaSlow !== null && analysis.ema50 !== null ? Math.sign(analysis.emaSlow - analysis.ema50) : 0,
      analysis.macd !== null && analysis.macdSignal !== null ? Math.sign(analysis.macd - analysis.macdSignal) : 0,
    ];
    const rise = horizonSigns.filter(value => value > 0).length;
    const fall = horizonSigns.filter(value => value < 0).length;
    return rise >= 2 ? "RISE" : fall >= 2 ? "FALL" : "WAIT";
  }
  const signs = [analysis.trendBps, analysis.momentumBps, analysis.emaFast !== null && analysis.emaSlow !== null ? analysis.emaFast - analysis.emaSlow : null]
    .map(value => value === null ? 0 : Math.sign(value));
  const rise = signs.filter(value => value > 0).length;
  const fall = signs.filter(value => value < 0).length;
  return rise >= 2 ? "RISE" : fall >= 2 ? "FALL" : "WAIT";
}

/** Do not publish or execute a contract-horizon call against a clear chart-frame reversal. */
export function blockConflictingTimeframeDecision(input: {
  decision: CentralDecision;
  chartBias: Analysis["direction"];
  contractBias: Analysis["direction"];
  chartTimeframeSeconds: number;
  forecastTimeframeSeconds: number;
}): CentralDecision {
  const { decision, chartBias, contractBias, chartTimeframeSeconds, forecastTimeframeSeconds } = input;
  if (chartBias === "WAIT" || contractBias === "WAIT" || chartBias === contractBias) return decision;
  const reason = `${chartTimeframeSeconds / 60}m chart momentum is ${chartBias}, opposing the ${forecastTimeframeSeconds / 60}m contract forecast ${contractBias}.`;
  return {
    ...decision,
    direction: "WAIT",
    confidence: null,
    contractParameters: null,
    riskAssessment: { ...decision.riskAssessment, executionEligible: false },
    rejectionReasons: [...new Set([...decision.rejectionReasons, reason])],
    explanation: `WAIT. ${reason} The chart direction and selected contract horizon disagree; rescan after the next completed candle.`,
  };
}
