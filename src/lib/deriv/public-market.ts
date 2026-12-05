import { closeDerivSocket, openDerivPublicSocket, requestDerivMessage } from "@/lib/deriv/demo-ws";

export type TrustedTick = { quote: number; epoch: number };
export type TrustedCandle = { epoch: number; open: number; high: number; low: number; close: number };

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? value as Record<string, unknown> : null;
}

/** Fetches canonical market data from Deriv; browser-submitted prices are never trusted here. */
export async function fetchDerivMarketData(symbol: string, timeframeSeconds: number, tickCount = 120, candleCount = 500, candleRange?: { start: number; end: number }) {
  if (!/^\w{2,30}$/.test(symbol) || ![60, 300, 900, 1800, 3600].includes(timeframeSeconds)) throw new Error("Invalid market request.");
  const socket = await openDerivPublicSocket();
  try {
    const [historyResponse, candleResponse] = await Promise.all([
      requestDerivMessage(socket, { ticks_history: symbol, count: tickCount, end: "latest", style: "ticks" }, "history"),
      requestDerivMessage(socket, { ticks_history: symbol, ...(candleRange ? { start: candleRange.start, end: candleRange.end } : { count: candleCount, end: "latest" }), granularity: timeframeSeconds, style: "candles" }, "candles"),
    ]);
    const history = object(historyResponse.history);
    const prices = Array.isArray(history?.prices) ? history.prices : [];
    const times = Array.isArray(history?.times) ? history.times : [];
    const candleRows = Array.isArray(candleResponse.candles) ? candleResponse.candles : [];
    const ticks: TrustedTick[] = prices.flatMap((quote, index) => Number.isFinite(Number(quote)) && Number.isInteger(Number(times[index])) ? [{ quote: Number(quote), epoch: Number(times[index]) }] : []).sort((a, b) => a.epoch - b.epoch);
    const candles: TrustedCandle[] = candleRows.flatMap(value => {
      const candle = object(value);
      if (!candle) return [];
      const item = { epoch: Number(candle.epoch), open: Number(candle.open), high: Number(candle.high), low: Number(candle.low), close: Number(candle.close) };
      return Number.isInteger(item.epoch) && [item.open, item.high, item.low, item.close].every(Number.isFinite)
        && item.low > 0 && item.high >= Math.max(item.open, item.low, item.close) && item.low <= Math.min(item.open, item.high, item.close) ? [item] : [];
    }).sort((a, b) => a.epoch - b.epoch);
    return { ticks, candles };
  } finally { closeDerivSocket(socket); }
}
