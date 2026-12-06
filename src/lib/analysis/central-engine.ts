import { analyzeMarketData, type Analysis, type CandleObservation, type TickObservation } from "@/lib/analysis/engine";
import type { TimeframeConfirmation } from "@/lib/analysis/decision";
export { readUserMarketAnnotations } from "@/lib/chart/drawings";

export function analyzeAcrossTimeframes(input: {
  ticks: TickObservation[];
  candlesByTimeframe: Record<number, CandleObservation[]>;
  primaryTimeframe: number;
  historicalTicks?: TickObservation[];
}) {
  const timeframeAnalyses = Object.entries(input.candlesByTimeframe).map(([timeframe, candles]) => ({
    timeframeSeconds: Number(timeframe),
    analysis: analyzeMarketData({ ticks: input.ticks, candles, ...(Number(timeframe) === input.primaryTimeframe ? { historicalTicks: input.historicalTicks } : {}) }),
  }));
  const analysis = timeframeAnalyses.find(item => item.timeframeSeconds === input.primaryTimeframe)?.analysis ?? analyzeMarketData({ ticks: input.ticks, candles: [] });
  const trends = timeframeAnalyses.filter(item => item.timeframeSeconds !== input.primaryTimeframe).flatMap(item => {
    const { emaFast, emaSlow, ema50, macd, macdSignal } = item.analysis;
    if (emaFast === null || emaSlow === null || ema50 === null || macd === null || macdSignal === null) return [];
    const rise = emaFast > emaSlow && emaSlow > ema50 && macd > macdSignal;
    const fall = emaFast < emaSlow && emaSlow < ema50 && macd < macdSignal;
    return rise || fall ? [{ timeframeSeconds: item.timeframeSeconds, direction: rise ? "RISE" as const : "FALL" as const }] : [];
  });
  const alignedTimeframes = trends.filter(item => item.direction === analysis.direction).map(item => item.timeframeSeconds);
  const conflictTimeframes = trends.filter(item => item.direction !== analysis.direction).map(item => item.timeframeSeconds);
  const unavailableTimeframes = Object.keys(input.candlesByTimeframe).map(Number).filter(value => value !== input.primaryTimeframe && !trends.some(item => item.timeframeSeconds === value));
  // An unavailable/sideways longer horizon is not a conflict. Require a
  // majority of the horizons that actually produced a direction, and fail
  // closed only when a directional higher-timeframe trend opposes the setup.
  const directionalTimeframes = alignedTimeframes.length + conflictTimeframes.length;
  // Larger horizons often have no clean EMA/MACD trend during a range. Treat
  // those as neutral; a clear opposing majority is the blocking condition.
  const enoughDirectionalEvidence = alignedTimeframes.length >= Math.ceil(directionalTimeframes / 2);
  const timeframeConfirmation: TimeframeConfirmation = analysis.direction === "WAIT" || conflictTimeframes.length > alignedTimeframes.length
    ? { status: conflictTimeframes.length > alignedTimeframes.length ? "CONFLICT" : "INSUFFICIENT", alignedTimeframes, conflictTimeframes, unavailableTimeframes }
    : { status: enoughDirectionalEvidence ? "ALIGNED" : "INSUFFICIENT", alignedTimeframes, conflictTimeframes, unavailableTimeframes };
  return { analysis, timeframeAnalyses, timeframeConfirmation };
}
