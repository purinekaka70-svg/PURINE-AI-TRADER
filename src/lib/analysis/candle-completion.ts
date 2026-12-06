import type { CandleObservation } from "./engine";

/** Return only OHLC bars whose full interval ended by the verified data timestamp. */
export function closedCandles(candles: CandleObservation[], timeframeSeconds: number, asOfEpoch: number): CandleObservation[] {
  if (!Number.isInteger(timeframeSeconds) || timeframeSeconds <= 0 || !Number.isFinite(asOfEpoch)) return [];
  return candles.filter(candle => Number.isInteger(candle.epoch) && candle.epoch + timeframeSeconds <= asOfEpoch);
}

export function closedCandlesByTimeframe(candlesByTimeframe: Record<number, CandleObservation[]>, asOfEpoch: number) {
  return Object.fromEntries(Object.entries(candlesByTimeframe).map(([timeframe, candles]) => {
    const seconds = Number(timeframe);
    return [seconds, closedCandles(candles, seconds, asOfEpoch)];
  })) as Record<number, CandleObservation[]>;
}
