import type { CandleObservation } from "@/lib/analysis/engine";

export type StructureZone = { direction: "RISE" | "FALL"; low: number; high: number; fromEpoch: number; kind: "FVG" | "ORDER_BLOCK" };
export type LiquidityLevel = { direction: "RISE" | "FALL"; price: number; touches: number; epoch: number };
export type MarketStructureContext = {
  break: "BULLISH_BOS" | "BEARISH_BOS" | "BULLISH_CHOCH" | "BEARISH_CHOCH" | "NONE";
  breakPrice: number | null;
  breakEpoch: number | null;
  priorTrend: "BULLISH" | "BEARISH" | "RANGE";
  sweep: "BUY_SIDE" | "SELL_SIDE" | "NONE";
  liquidity: LiquidityLevel[];
  zones: StructureZone[];
};

type Pivot = { index: number; price: number; epoch: number };
function pivots(candles: CandleObservation[], side: "high" | "low"): Pivot[] {
  const result: Pivot[] = [];
  for (let index = 2; index < candles.length - 2; index++) {
    const price = side === "high" ? candles[index].high : candles[index].low;
    const neighbors = candles.slice(index - 2, index + 3).filter((_, offset) => offset !== 2);
    if (neighbors.every(candle => side === "high" ? price >= candle.high : price <= candle.low)) result.push({ index, price, epoch: candles[index].epoch });
  }
  return result;
}

/** Price-only market structure. Volume is intentionally excluded because Deriv synthetic indices do not supply genuine traded volume. */
export function analyzeMarketStructure(candlesInput: CandleObservation[], atr: number): MarketStructureContext {
  const candles = candlesInput.filter(candle => Number.isFinite(candle.epoch) && [candle.open, candle.high, candle.low, candle.close].every(Number.isFinite)).sort((a, b) => a.epoch - b.epoch).slice(-160);
  const empty: MarketStructureContext = { break: "NONE", breakPrice: null, breakEpoch: null, priorTrend: "RANGE", sweep: "NONE", liquidity: [], zones: [] };
  if (candles.length < 12 || !(atr > 0) || !Number.isFinite(atr)) return empty;
  const highs = pivots(candles, "high"), lows = pivots(candles, "low"), last = candles.at(-1)!;
  const recentHighs = highs.slice(-2), recentLows = lows.slice(-2);
  const rising = recentHighs.length === 2 && recentLows.length === 2 && recentHighs[1].price > recentHighs[0].price && recentLows[1].price > recentLows[0].price;
  const falling = recentHighs.length === 2 && recentLows.length === 2 && recentHighs[1].price < recentHighs[0].price && recentLows[1].price < recentLows[0].price;
  const priorTrend = rising ? "BULLISH" : falling ? "BEARISH" : "RANGE";
  const lastHigh = highs.at(-1), lastLow = lows.at(-1);
  const brokeUp = Boolean(lastHigh && last.close > lastHigh.price + atr * 0.02 && lastHigh.index < candles.length - 1);
  const brokeDown = Boolean(lastLow && last.close < lastLow.price - atr * 0.02 && lastLow.index < candles.length - 1);
  const structureBreak: MarketStructureContext["break"] = brokeUp
    ? priorTrend === "BEARISH" ? "BULLISH_CHOCH" : "BULLISH_BOS"
    : brokeDown ? priorTrend === "BULLISH" ? "BEARISH_CHOCH" : "BEARISH_BOS" : "NONE";
  const sweptHigh = Boolean(lastHigh && last.high > lastHigh.price + atr * 0.04 && last.close < lastHigh.price);
  const sweptLow = Boolean(lastLow && last.low < lastLow.price - atr * 0.04 && last.close > lastLow.price);
  const sweep = sweptHigh ? "BUY_SIDE" : sweptLow ? "SELL_SIDE" : "NONE";

  const pivotsBySide = [
    ...highs.slice(-30).map(pivot => ({ direction: "FALL" as const, ...pivot })),
    ...lows.slice(-30).map(pivot => ({ direction: "RISE" as const, ...pivot })),
  ].sort((a, b) => a.index - b.index);
  const liquidity: LiquidityLevel[] = [];
  for (const pivot of pivotsBySide) {
    const match = liquidity.find(level => level.direction === pivot.direction && Math.abs(level.price - pivot.price) <= atr * 0.12);
    if (match) { match.price = (match.price * match.touches + pivot.price) / (match.touches + 1); match.touches++; match.epoch = Math.max(match.epoch, pivot.epoch); }
    else liquidity.push({ direction: pivot.direction, price: pivot.price, touches: 1, epoch: pivot.epoch });
  }

  const zones: StructureZone[] = [];
  for (let index = Math.max(2, candles.length - 12); index < candles.length; index++) {
    const twoBack = candles[index - 2], current = candles[index];
    const bullLow = twoBack.high, bullHigh = current.low;
    const bearLow = current.high, bearHigh = twoBack.low;
    if (bullHigh - bullLow >= atr * 0.08 && candles.slice(index + 1).every(candle => candle.low > bullLow)) zones.push({ direction: "RISE", low: bullLow, high: bullHigh, fromEpoch: current.epoch, kind: "FVG" });
    if (bearHigh - bearLow >= atr * 0.08 && candles.slice(index + 1).every(candle => candle.high < bearHigh)) zones.push({ direction: "FALL", low: bearLow, high: bearHigh, fromEpoch: current.epoch, kind: "FVG" });
  }

  const brokenDirection = structureBreak.startsWith("BULLISH") ? "RISE" : structureBreak.startsWith("BEARISH") ? "FALL" : null;
  if (brokenDirection) {
    const start = Math.max(0, candles.length - 7);
    for (let index = candles.length - 2; index >= start; index--) {
      const candle = candles[index];
      const opposing = brokenDirection === "RISE" ? candle.close < candle.open : candle.close > candle.open;
      if (!opposing) continue;
      zones.push({ direction: brokenDirection, low: candle.low, high: candle.high, fromEpoch: candle.epoch, kind: "ORDER_BLOCK" });
      break;
    }
  }
  const breakPivot = structureBreak.startsWith("BULLISH") ? lastHigh : structureBreak.startsWith("BEARISH") ? lastLow : null;
  return { break: structureBreak, breakPrice: breakPivot?.price ?? null, breakEpoch: breakPivot?.epoch ?? null, priorTrend, sweep, liquidity: liquidity.filter(level => level.touches >= 2).slice(-8), zones: zones.slice(-8) };
}
