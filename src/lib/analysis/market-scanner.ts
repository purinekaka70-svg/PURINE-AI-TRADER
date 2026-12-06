import type { Analysis, CandleObservation, Direction, TickObservation } from "./engine.ts";
import type { ChartDrawing } from "../chart/drawings.ts";
import { analyzeMarketStructure, type MarketStructureContext } from "./market-structure.ts";

export type ScannerLevel = { price: number; epoch: number; strength: "major" | "minor"; kind: "support" | "resistance" };
export type EntrySetup = {
  direction: Exclude<Direction, "WAIT">;
  status: "POTENTIAL" | "APPROACHING" | "CONFIRMATION_PENDING" | "RETEST_PENDING" | "CONFIRMED" | "EXPIRED" | "INVALIDATED" | "WAIT";
  entryLow: number | null;
  entryHigh: number | null;
  confirmationPrice: number | null;
  invalidationPrice: number | null;
  targetPrice: number | null;
  trigger: string;
  reason: string;
  expiresAt: number;
  qualityScore?: number;
  riskReward?: number | null;
  currentRiskReward?: number | null;
  evidence?: string[];
};

export type MarketScan = {
  market: string;
  scannedAt: number;
  durationMinutes: number;
  currentPrice: number;
  timeframeSeconds: number;
  forecastTimeframeSeconds?: number;
  tickCount: number;
  candleCount: number;
  analyzedTimeframes: number[];
  trend: "BULLISH" | "BEARISH" | "SIDEWAYS" | "UNCLEAR";
  support: ScannerLevel[];
  resistance: ScannerLevel[];
  structure: string;
  momentum: "INCREASING" | "DECREASING" | "MIXED" | "UNCLEAR";
  approachingLevel: ScannerLevel | null;
  breakout: string;
  reversal: string;
  setups: { RISE: EntrySetup; FALL: EntrySetup };
  drawings: ChartDrawing[];
  findings: string[];
  marketStructure?: MarketStructureContext;
  expiresAt: number;
};

export function evaluateSetupOutcome(setup: EntrySetup, ticks: TickObservation[], scannedAt: number, alreadyEntered = false) {
  const subsequent = ticks.filter(tick => tick.epoch > scannedAt && Number.isFinite(tick.quote) && tick.quote > 0).sort((a, b) => a.epoch - b.epoch);
  if (!subsequent.length || setup.entryLow === null || setup.entryHigh === null || setup.targetPrice === null || setup.invalidationPrice === null) return null;
  let entered = alreadyEntered;
  for (const tick of subsequent) {
    if (!entered && tick.quote >= setup.entryLow && tick.quote <= setup.entryHigh) { entered = true; continue; }
    if (!entered) continue;
    if (setup.direction === "RISE" && tick.quote >= setup.targetPrice) return { entryReached: true, outcome: "SUCCEEDED" as const, subsequentPrice: tick.quote, checkedAt: tick.epoch };
    if (setup.direction === "RISE" && tick.quote <= setup.invalidationPrice) return { entryReached: true, outcome: "FAILED" as const, subsequentPrice: tick.quote, checkedAt: tick.epoch };
    if (setup.direction === "FALL" && tick.quote <= setup.targetPrice) return { entryReached: true, outcome: "SUCCEEDED" as const, subsequentPrice: tick.quote, checkedAt: tick.epoch };
    if (setup.direction === "FALL" && tick.quote >= setup.invalidationPrice) return { entryReached: true, outcome: "FAILED" as const, subsequentPrice: tick.quote, checkedAt: tick.epoch };
  }
  const last = subsequent.at(-1)!;
  if (last.epoch >= setup.expiresAt) return { entryReached: entered, outcome: entered ? "EXPIRED" as const : "NOT_REACHED" as const, subsequentPrice: last.quote, checkedAt: last.epoch };
  return entered ? { entryReached: true, outcome: null, subsequentPrice: last.quote, checkedAt: last.epoch } : null;
}

function pivotLevels(candles: CandleObservation[], currentPrice: number, atr: number, kind: "support" | "resistance"): ScannerLevel[] {
  const rows = candles.slice(-120);
  const pivots: { price: number; epoch: number; count: number }[] = [];
  for (let i = 2; i < rows.length - 2; i++) {
    const value = kind === "support" ? rows[i].low : rows[i].high;
    const neighbors = rows.slice(i - 2, i + 3).filter((_, offset) => offset !== 2);
    const pivot = kind === "support" ? neighbors.every(candle => value <= candle.low) : neighbors.every(candle => value >= candle.high);
    if (!pivot || (kind === "support" ? value > currentPrice : value < currentPrice)) continue;
    const match = pivots.find(level => Math.abs(level.price - value) <= Math.max(atr * 0.22, currentPrice * 0.00008));
    if (match) { match.price = (match.price * match.count + value) / (match.count + 1); match.count++; }
    else pivots.push({ price: value, epoch: rows[i].epoch, count: 1 });
  }
  return pivots.map(level => ({ price: level.price, epoch: level.epoch, strength: level.count >= 2 ? "major" as const : "minor" as const, kind }))
    .sort((a, b) => kind === "support" ? b.price - a.price : a.price - b.price).slice(0, 3);
}

function setup(direction: "RISE" | "FALL", input: {
  current: number; level: ScannerLevel | null; nextTarget: ScannerLevel | null; atr: number; analysis: Analysis; centralDirection: Direction; timeframeAligned: boolean; timeframeAllowsEntry?: boolean; durationMinutes?: number; latest: CandleObservation; previous: CandleObservation; expiresAt: number; now: number; marketStructure: MarketStructureContext;
}): EntrySetup {
  const { current, level, nextTarget, atr, analysis, centralDirection, timeframeAligned, latest, previous, expiresAt, now, marketStructure } = input;
  const noEntry = (reason: string): EntrySetup => ({ direction, status: "WAIT", entryLow: null, entryHigh: null, confirmationPrice: null, invalidationPrice: null, targetPrice: null, trigger: "Wait for verified levels and a bounded entry.", reason, expiresAt, qualityScore: 0, riskReward: null, currentRiskReward: null, evidence: [] });
  if (!Number.isFinite(atr) || atr <= 0) return noEntry("Insufficient candle structure to define a bounded entry zone.");
  const sign = direction === "RISE" ? 1 : -1;
  const emaPrice = analysis.emaFast;
  const timeframeAllowsEntry = input.timeframeAllowsEntry ?? timeframeAligned;
  const candleDirectional = direction === "RISE" ? latest.close > latest.open : latest.close < latest.open;
  const momentumEmaAligned = emaPrice !== null && analysis.emaSlow !== null
    && (direction === "RISE" ? emaPrice > analysis.emaSlow : emaPrice < analysis.emaSlow);
  const momentumAligned = Math.sign(analysis.momentumBps ?? 0) === sign;
  const momentumTrendReady = centralDirection === direction && timeframeAllowsEntry
    && analysis.risk !== "high" && analysis.risk !== "unassessed" && momentumEmaAligned && momentumAligned;
  const opposingEngulfing = direction === "RISE"
    ? latest.close < latest.open && previous.close > previous.open && latest.open >= previous.close && latest.close <= previous.open
    : latest.close > latest.open && previous.close < previous.open && latest.open <= previous.close && latest.close >= previous.open;
  const strongOpposingCandle = analysis.falseBreakout || opposingEngulfing;
  const continuationConfirms = candleDirectional && momentumTrendReady;
  // Directional Rise/Fall continuation can be forecast from aligned live
  // momentum, EMAs, and contract-horizon candles. A missing candle pattern is
  // not a mandatory retest; a strong candle against the setup still vetoes it.
  const continuationTrendReady = momentumTrendReady && !strongOpposingCandle;
  const swingLevel = level?.price ?? null;
  const referencePrice = swingLevel ?? emaPrice ?? current;
  const atrReference = swingLevel === null && !continuationTrendReady;
  const swingZoneLow = direction === "RISE" ? referencePrice - atr * (atrReference ? 0.1 : 0) : referencePrice - atr * (atrReference ? 0.1 : 0.2);
  const swingZoneHigh = direction === "RISE" ? referencePrice + atr * (atrReference ? 0.1 : 0.2) : referencePrice + atr * (atrReference ? 0.1 : 0.2);
  const swingNear = swingLevel !== null && current >= swingZoneLow - atr * 0.35 && current <= swingZoneHigh + atr * 0.35;
  const outsideSwingZone = swingLevel !== null && (current < swingZoneLow || current > swingZoneHigh);
  // Rise/Fall contracts settle on direction at expiry; a nearby swing zone is
  // useful chart context, but it must not force a retest when live continuation
  // evidence confirms an entry at the current quote.
  // A fixed-duration Rise/Fall entry is taken at the current quote. Support,
  // resistance and EMA zones remain plotted context; price need not revisit
  // one before the forecast can qualify.
  const continuationEntry = continuationTrendReady;
  const zoneLow = continuationEntry ? direction === "RISE" ? emaPrice! - atr * 0.12 : emaPrice! - atr * 0.06 : swingZoneLow;
  const zoneHigh = continuationEntry ? direction === "RISE" ? emaPrice! + atr * 0.06 : emaPrice! + atr * 0.12 : swingZoneHigh;
  const confirmationPrice = continuationEntry ? emaPrice! : direction === "RISE" ? referencePrice + atr * 0.12 : referencePrice - atr * 0.12;
  const invalidationPrice = continuationEntry ? direction === "RISE" ? emaPrice! - atr * 0.45 : emaPrice! + atr * 0.45 : direction === "RISE" ? referencePrice - atr * 0.45 : referencePrice + atr * 0.45;
  const candleConfirms = direction === "RISE"
    ? latest.close > latest.open && (latest.close > previous.high || (previous.close < previous.open && latest.close >= previous.open && latest.open <= previous.close))
    : latest.close < latest.open && (latest.close < previous.low || (previous.close > previous.open && latest.open >= previous.close && latest.close <= previous.open));
  const priceConfirms = direction === "RISE" ? current >= confirmationPrice : current <= confirmationPrice;
  const priceSign = Math.sign(analysis.momentumBps ?? 0);
  const invalidated = direction === "RISE" ? current <= invalidationPrice : current >= invalidationPrice;
  const movedAway = !continuationEntry && (direction === "RISE" ? current > zoneHigh + atr * 0.65 : current < zoneLow - atr * 0.65);
  const near = continuationEntry ? current >= zoneLow - atr * 0.23 && current <= zoneHigh + atr * 0.23 : atrReference ? current >= zoneLow - atr * 0.35 && current <= zoneHigh + atr * 0.35 : swingNear;
  const continuationStop = current - sign * atr * 0.45;
  const continuationTargetLevel = nextTarget && (direction === "RISE" ? nextTarget.price > current : nextTarget.price < current) ? nextTarget.price : current + sign * atr * 1.5;
  const marketPriceAligned = emaPrice !== null && (direction === "RISE" ? current >= emaPrice : current <= emaPrice);
  const liveContinuationEntry = continuationEntry && continuationTrendReady && !invalidated
    && marketPriceAligned && priceSign === sign && timeframeAllowsEntry
    && sign * (continuationTargetLevel - current) > 0;
  const confirmed = continuationEntry
    ? liveContinuationEntry
    : !invalidated && !movedAway && near && priceConfirms && (candleConfirms || continuationConfirms)
      && priceSign === sign && centralDirection === direction && timeframeAllowsEntry && analysis.risk !== "high" && analysis.risk !== "unassessed";
  const confirmationBlockers = [
    continuationEntry && !marketPriceAligned ? "current price is not aligned with the fast EMA" : !continuationEntry && !priceConfirms ? "price must move " + (direction === "RISE" ? "above " : "below ") + confirmationPrice.toFixed(5) : null,
    priceSign !== sign ? "live tick momentum must turn " + direction.toLowerCase() : null,
    strongOpposingCandle ? "a strong opposite candle or false-break signal invalidates this continuation" : null,
    !(candleConfirms || continuationConfirms) && !continuationEntry ? "a confirming " + direction.toLowerCase() + " candle is still needed" : null,
    centralDirection !== direction ? "the central short-term decision is " + centralDirection : null,
    !timeframeAllowsEntry ? "the selected-horizon timeframe check is not aligned" : null,
    analysis.risk === "high" || analysis.risk === "unassessed" ? "risk is " + analysis.risk : null,
  ].filter((item): item is string => item !== null);
  const status: EntrySetup["status"] = now >= expiresAt ? "EXPIRED" : invalidated ? "INVALIDATED" : confirmed ? "CONFIRMED" : atrReference ? "POTENTIAL" : movedAway ? "RETEST_PENDING" : near && (candleConfirms || continuationConfirms) ? "CONFIRMATION_PENDING" : near ? "APPROACHING" : "POTENTIAL";
  const plannedTarget = continuationEntry
    ? nextTarget && (direction === "RISE" ? nextTarget.price > confirmationPrice : nextTarget.price < confirmationPrice) ? nextTarget.price : confirmationPrice + sign * atr
    : nextTarget && (direction === "RISE" ? nextTarget.price > current : nextTarget.price < current) ? nextTarget.price : current + sign * atr;
  const target = liveContinuationEntry ? continuationTargetLevel : plannedTarget;
  const effectiveEntry = liveContinuationEntry ? current : confirmationPrice;
  const effectiveStop = liveContinuationEntry ? continuationStop : invalidationPrice;
  const rewardDistance = sign * (target - effectiveEntry);
  const riskDistance = Math.abs(effectiveEntry - effectiveStop);
  const riskReward = rewardDistance > 0 ? rewardDistance / Math.max(riskDistance, atr * 0.01) : null;
  const currentRewardDistance = sign * (target - current);
  const currentRiskDistance = Math.abs(current - effectiveStop);
  const currentRiskReward = currentRewardDistance > 0 && currentRiskDistance > 0 ? currentRewardDistance / Math.max(currentRiskDistance, atr * 0.01) : null;
  const reason = status === "CONFIRMED" ? liveContinuationEntry ? `Current-quote ${direction.toLowerCase()} forecast confirmed for the ${input.durationMinutes ?? 1}-minute contract by EMA trend, live momentum, timeframe evidence, and risk checks. Chart zones are context only.` : "Price is in the chart reference zone; candle, momentum, central decision, timeframe, and risk checks agree."
    : status === "INVALIDATED" ? "Price crossed the setup invalidation level."
      : status === "EXPIRED" ? "The selected contract horizon has elapsed; rescan before using this setup."
        : atrReference ? `No swing level is verified for ${direction.toLowerCase()}; this bounded EMA/ATR plan is a reference only, and directional confirmation is still required.`
        : status === "APPROACHING" ? "Price is near a chart reference; candle and central confirmation are still required."
          : status === "CONFIRMATION_PENDING" ? "Entry is near the planned zone, but " + (confirmationBlockers.length ? confirmationBlockers.join("; ") : "one or more confirmation checks are still incomplete") + "."
            : continuationEntry && !near ? "The current-quote trend checks are not all satisfied: " + (confirmationBlockers.length ? confirmationBlockers.join("; ") : "wait for fresh market evidence") + ". A retest is not required."
              : movedAway ? "Price moved away from the " + direction.toLowerCase() + " swing reference. A retest is not required; current-quote checks are pending because " + (confirmationBlockers.length ? confirmationBlockers.join("; ") : "fresh directional evidence is incomplete") + "." : "Monitor the swing reference; no entry trigger is confirmed.";
  const trigger = atrReference
    ? `Reference only: ${direction} zone ${zoneLow.toFixed(5)}-${zoneHigh.toFixed(5)}; require price ${direction === "RISE" ? "above" : "below"} ${confirmationPrice.toFixed(5)} plus a confirming candle.`
    : liveContinuationEntry
    ? `Current-quote ${direction.toLowerCase()} forecast at ${current.toFixed(5)} for the selected ${input.durationMinutes ?? 1}-minute contract; chart invalidation ${continuationStop.toFixed(5)} and target reference ${continuationTargetLevel.toFixed(5)}.`
    : continuationEntry
      ? `Trend continuation entry near EMA(9) ${confirmationPrice.toFixed(5)} after a ${direction.toLowerCase()} candle and matching live momentum.`
    : `Entry only on a ${direction.toLowerCase()} retest of ${referencePrice.toFixed(5)} with price ${direction === "RISE" ? "above" : "below"} ${confirmationPrice.toFixed(5)} and a confirming candle.`;
  const evidence: string[] = [];
  const emaAligned = analysis.emaFast !== null && analysis.emaSlow !== null && (direction === "RISE" ? analysis.emaFast > analysis.emaSlow : analysis.emaFast < analysis.emaSlow);
  if (emaAligned) evidence.push("EMA trend aligned");
  if (Math.sign(analysis.momentumBps ?? 0) === sign) evidence.push("tick momentum aligned");
  if (timeframeAligned) evidence.push("higher-timeframe evidence aligned");
  if ((direction === "RISE" && marketStructure.break.startsWith("BULLISH")) || (direction === "FALL" && marketStructure.break.startsWith("BEARISH"))) evidence.push(`supportive ${marketStructure.break.replace("_", " ")}`);
  if ((direction === "RISE" && marketStructure.sweep === "SELL_SIDE") || (direction === "FALL" && marketStructure.sweep === "BUY_SIDE")) evidence.push("liquidity sweep supports reversal");
  const hasZoneConfluence = marketStructure.zones.some(zone => zone.direction === direction && zone.high >= zoneLow - atr * 0.15 && zone.low <= zoneHigh + atr * 0.15);
  if (hasZoneConfluence) evidence.push("entry overlaps an active price imbalance/order block");
  if (candleDirectional) evidence.push("latest candle direction aligned");
  const qualityScore = Math.min(100, (emaAligned ? 20 : 0) + (Math.sign(analysis.momentumBps ?? 0) === sign ? 15 : 0) + (timeframeAligned ? 15 : 0)
    + (((direction === "RISE" && marketStructure.break.startsWith("BULLISH")) || (direction === "FALL" && marketStructure.break.startsWith("BEARISH"))) ? 15 : 0)
    + (((direction === "RISE" && marketStructure.sweep === "SELL_SIDE") || (direction === "FALL" && marketStructure.sweep === "BUY_SIDE")) ? 10 : 0)
    + (hasZoneConfluence ? 10 : 0) + (candleDirectional ? 5 : 0));
  return { direction, status, entryLow: liveContinuationEntry ? current - atr * 0.03 : zoneLow, entryHigh: liveContinuationEntry ? current + atr * 0.03 : zoneHigh, confirmationPrice: liveContinuationEntry ? current : confirmationPrice, invalidationPrice: effectiveStop, targetPrice: target, trigger, reason, expiresAt, qualityScore, riskReward, currentRiskReward, evidence };
}

export function scanMarketStructure(input: {
  market: string; timeframeSeconds: number; forecastTimeframeSeconds?: number; durationMinutes?: number; ticks: TickObservation[]; candles: CandleObservation[]; analysis: Analysis; centralDirection: Direction; timeframeAligned: boolean; timeframeAllowsEntry?: boolean; analyzedTimeframes?: number[]; now?: number;
}): MarketScan | null {
  const ticks = input.ticks.filter(tick => Number.isFinite(tick.quote) && Number.isInteger(tick.epoch)).sort((a, b) => a.epoch - b.epoch);
  const candles = input.candles.filter(candle => Number.isFinite(candle.close) && candle.epoch > 0).sort((a, b) => a.epoch - b.epoch);
  const lastTick = ticks.at(-1), latest = candles.at(-1), previous = candles.at(-2);
  if (!lastTick || !latest || !previous || candles.length < 20) return null;
  const now = input.now ?? lastTick.epoch;
  const current = lastTick.quote;
  const ranges = candles.slice(1).map((candle, index) => Math.max(candle.high - candle.low, Math.abs(candle.high - candles[index].close), Math.abs(candle.low - candles[index].close)));
  const atr = ranges.slice(-14).reduce((sum, value) => sum + value, 0) / Math.max(1, ranges.slice(-14).length);
  if (!(atr > 0) || !Number.isFinite(atr)) return null;
  const support = pivotLevels(candles, current, atr, "support");
  const resistance = pivotLevels(candles, current, atr, "resistance");
  const closes = candles.slice(-12).map(candle => candle.close);
  const riseCount = closes.slice(1).filter((value, index) => value > closes[index]).length;
  const fallCount = closes.slice(1).filter((value, index) => value < closes[index]).length;
  const trend: MarketScan["trend"] = input.analysis.emaFast === null || input.analysis.emaSlow === null ? "UNCLEAR"
    : Math.abs(input.analysis.emaFast - input.analysis.emaSlow) <= atr * 0.08 ? "SIDEWAYS"
      : input.analysis.emaFast > input.analysis.emaSlow && current > input.analysis.emaSlow ? "BULLISH"
        : input.analysis.emaFast < input.analysis.emaSlow && current < input.analysis.emaSlow ? "BEARISH" : "SIDEWAYS";
  const momentum: MarketScan["momentum"] = input.analysis.momentumBps === null ? "UNCLEAR"
    : input.analysis.momentumBps > 0 && riseCount >= fallCount ? "INCREASING"
      : input.analysis.momentumBps < 0 && fallCount >= riseCount ? "DECREASING" : "MIXED";
  const closest = [...support, ...resistance].sort((a, b) => Math.abs(a.price - current) - Math.abs(b.price - current))[0] ?? null;
  const approachingLevel = closest && Math.abs(closest.price - current) <= atr * 0.5 ? closest : null;
  const lastHigh = candles.slice(-21, -1).reduce((value, candle) => Math.max(value, candle.high), -Infinity);
  const lastLow = candles.slice(-21, -1).reduce((value, candle) => Math.min(value, candle.low), Infinity);
  const breakout = latest.close > lastHigh ? "Confirmed candle close above the prior 20-candle high." : latest.close < lastLow ? "Confirmed candle close below the prior 20-candle low." : "No 20-candle close breakout is confirmed.";
  const reversal = latest.close > latest.open && previous.close < previous.open ? "Bullish candle reversal attempt; requires follow-through." : latest.close < latest.open && previous.close > previous.open ? "Bearish candle reversal attempt; requires follow-through." : "No two-candle reversal pattern detected.";
  const topSupport = support[0] ?? null, nextSupport = support[1] ?? null;
  const topResistance = resistance[0] ?? null, nextResistance = resistance[1] ?? null;
  const marketStructure = analyzeMarketStructure(candles, atr);
  const durationMinutes = input.durationMinutes ?? 1;
  const expiresAt = now + durationMinutes * 60;
  const rise = setup("RISE", { current, level: topSupport, nextTarget: topResistance, atr, analysis: input.analysis, centralDirection: input.centralDirection, timeframeAligned: input.timeframeAligned, timeframeAllowsEntry: input.timeframeAllowsEntry, durationMinutes, latest, previous, expiresAt, now, marketStructure });
  const fall = setup("FALL", { current, level: topResistance, nextTarget: topSupport, atr, analysis: input.analysis, centralDirection: input.centralDirection, timeframeAligned: input.timeframeAligned, timeframeAllowsEntry: input.timeframeAllowsEntry, durationMinutes, latest, previous, expiresAt, now, marketStructure });
  const drawings: ChartDrawing[] = [];
  const addLevel = (level: ScannerLevel | null, label: string, color: string) => {
    if (!level) return;
    drawings.push({ id: `scan-${label}-${level.epoch}`, tool: label.includes("SUPPORT") ? "support_level" : "resistance_level", anchors: [{ epoch: level.epoch, price: level.price }], color, width: level.strength === "major" ? 3 : 1, lineStyle: level.strength === "major" ? "solid" : "dashed", locked: true });
  };
  addLevel(topSupport, "MAJOR_SUPPORT", "#38c99a"); addLevel(nextSupport, "MINOR_SUPPORT", "#73a992");
  addLevel(topResistance, "MAJOR_RESISTANCE", "#ef817b"); addLevel(nextResistance, "MINOR_RESISTANCE", "#bd8580");
  if (marketStructure.breakPrice !== null && marketStructure.breakEpoch !== null) drawings.push({ id: `scan-${marketStructure.break.toLowerCase()}-${marketStructure.breakEpoch}`, tool: marketStructure.break.startsWith("BULLISH") ? "resistance_level" : "support_level", anchors: [{ epoch: marketStructure.breakEpoch, price: marketStructure.breakPrice }], color: "#b69ae8", width: 2, lineStyle: "solid", locked: true });
  for (const level of marketStructure.liquidity) drawings.push({ id: `scan-liquidity-${level.direction}-${level.epoch}`, tool: level.direction === "RISE" ? "support_level" : "resistance_level", anchors: [{ epoch: level.epoch, price: level.price }], color: "#e0bd68", width: 1, lineStyle: "dotted", locked: true });
  for (const zone of marketStructure.zones) drawings.push({ id: `scan-${zone.kind}-${zone.direction}-${zone.fromEpoch}`, tool: "horizontal_zone", anchors: [{ epoch: zone.fromEpoch, price: zone.high }, { epoch: now, price: zone.low }], color: zone.kind === "FVG" ? "#7c83d6" : zone.direction === "RISE" ? "#38c99a" : "#ef817b", width: 1, lineStyle: "dashed", locked: true });
  const pivotHighs: CandleObservation[] = [], pivotLows: CandleObservation[] = [];
  for (let index = 2; index < candles.length - 2; index++) {
    const window = candles.slice(index - 2, index + 3), candle = candles[index];
    if (window.filter((_, offset) => offset !== 2).every(item => candle.high >= item.high)) pivotHighs.push(candle);
    if (window.filter((_, offset) => offset !== 2).every(item => candle.low <= item.low)) pivotLows.push(candle);
  }
  for (const pivot of pivotHighs.slice(-3)) drawings.push({ id: `scan-swing-high-${pivot.epoch}`, tool: "resistance_level", anchors: [{ epoch: pivot.epoch, price: pivot.high }], color: "#b77e77", width: 1, lineStyle: "dotted", locked: true });
  for (const pivot of pivotLows.slice(-3)) drawings.push({ id: `scan-swing-low-${pivot.epoch}`, tool: "support_level", anchors: [{ epoch: pivot.epoch, price: pivot.low }], color: "#709c89", width: 1, lineStyle: "dotted", locked: true });
  const lows = pivotLows.slice(-2), highs = pivotHighs.slice(-2);
  const risingHighs = highs.length === 2 && highs[1].high > highs[0].high;
  const fallingHighs = highs.length === 2 && highs[1].high < highs[0].high;
  const risingLows = lows.length === 2 && lows[1].low > lows[0].low;
  const fallingLows = lows.length === 2 && lows[1].low < lows[0].low;
  const structure = risingHighs && risingLows ? "higher highs and higher lows" : fallingHighs && fallingLows ? "lower highs and lower lows" : "mixed swing structure";
  if (risingLows) drawings.push({ id: `scan-uptrend-${lows[0].epoch}`, tool: "trend_line", anchors: [{ epoch: lows[0].epoch, price: lows[0].low }, { epoch: lows[1].epoch, price: lows[1].low }], color: "#48c69b", width: 2, lineStyle: "solid", locked: true });
  else if (fallingHighs) drawings.push({ id: `scan-downtrend-${highs[0].epoch}`, tool: "trend_line", anchors: [{ epoch: highs[0].epoch, price: highs[0].high }, { epoch: highs[1].epoch, price: highs[1].high }], color: "#e17d79", width: 2, lineStyle: "solid", locked: true });
  if (risingLows && highs.length && highs.at(-1)!.epoch >= lows[0].epoch) drawings.push({ id: `scan-channel-${lows[0].epoch}`, tool: "trend_channel", anchors: [{ epoch: lows[0].epoch, price: lows[0].low }, { epoch: lows[1].epoch, price: lows[1].low }, { epoch: highs.at(-1)!.epoch, price: highs.at(-1)!.high }], color: "#679fc0", width: 1, lineStyle: "dashed", locked: true });
  const consolidation = candles.slice(-12);
  const consolidationHigh = Math.max(...consolidation.map(candle => candle.high)), consolidationLow = Math.min(...consolidation.map(candle => candle.low));
  if (consolidation.length >= 12 && consolidationHigh - consolidationLow <= atr * 2.4) {
    drawings.push({ id: `scan-range-high-${latest.epoch}`, tool: "horizontal_line", anchors: [{ epoch: consolidation[0].epoch, price: consolidationHigh }], color: "#a99561", width: 1, lineStyle: "dotted", locked: true });
    drawings.push({ id: `scan-range-low-${latest.epoch}`, tool: "horizontal_line", anchors: [{ epoch: consolidation[0].epoch, price: consolidationLow }], color: "#a99561", width: 1, lineStyle: "dotted", locked: true });
  }
  const breakoutEpoch = latest.epoch;
  if (latest.close > lastHigh) drawings.push({ id: `scan-breakout-${breakoutEpoch}`, tool: "horizontal_line", anchors: [{ epoch: breakoutEpoch, price: lastHigh }], color: "#69a9e8", width: 2, lineStyle: "dashed", locked: true });
  else if (latest.close < lastLow) drawings.push({ id: `scan-breakdown-${breakoutEpoch}`, tool: "horizontal_line", anchors: [{ epoch: breakoutEpoch, price: lastLow }], color: "#bc85d1", width: 2, lineStyle: "dashed", locked: true });
  for (const [direction, candidate] of [["RISE", rise], ["FALL", fall]] as const) {
    if (candidate.entryLow === null || candidate.entryHigh === null) continue;
    const level = direction === "RISE" ? topSupport : topResistance;
    // Use candle epochs that are guaranteed to exist in the chart time scale;
    // the newest tick epoch can be inside an unclosed candle and map to null.
    const chartEpoch = latest.epoch;
    const setupKey = level?.epoch ?? chartEpoch;
    drawings.push({ id: `scan-${direction}-zone-${setupKey}`, tool: "entry_zone", anchors: [{ epoch: candles[Math.max(0, candles.length - 25)].epoch, price: candidate.entryLow }, { epoch: chartEpoch, price: candidate.entryHigh }], color: direction === "RISE" ? "#38c99a" : "#ef817b", width: 1, lineStyle: "dotted", locked: true });
    if (candidate.invalidationPrice !== null) drawings.push({ id: `scan-${direction}-invalidation-${setupKey}`, tool: "horizontal_line", anchors: [{ epoch: chartEpoch, price: candidate.invalidationPrice }], color: "#e66a71", width: 1, lineStyle: "dashed", locked: true });
    if (candidate.confirmationPrice !== null) drawings.push({ id: `scan-${direction}-confirmation-${setupKey}`, tool: "horizontal_line", anchors: [{ epoch: chartEpoch, price: candidate.confirmationPrice }], color: direction === "RISE" ? "#2bbf91" : "#e58a70", width: 2, lineStyle: "solid", locked: true });
    if (candidate.targetPrice !== null) drawings.push({ id: `scan-${direction}-target-${setupKey}`, tool: "target_level", anchors: [{ epoch: chartEpoch, price: candidate.targetPrice }], color: "#e0bd68", width: 1, lineStyle: "dashed", locked: true });
  }
  const findings = [
    `Trend is ${trend.toLowerCase()}; swing structure: ${structure}; analysis structure: ${input.analysis.structure}.`,
    `Nearest support ${topSupport ? topSupport.price.toFixed(5) : "unavailable"}; nearest resistance ${topResistance ? topResistance.price.toFixed(5) : "unavailable"}.`,
    `Momentum is ${momentum.toLowerCase()}. ${breakout}`,
    `RSI ${input.analysis.rsi14?.toFixed(1) ?? "unavailable"}; ATR ${atr.toFixed(5)}; latest candle ${input.analysis.candlePattern}.`,
    `RISE ${rise.status.toLowerCase()}: ${rise.reason}`,
    `FALL ${fall.status.toLowerCase()}: ${fall.reason}`,
    `Structure signal: ${marketStructure.break.replaceAll("_", " ").toLowerCase()}; prior swing trend ${marketStructure.priorTrend.toLowerCase()}.`,
    `Liquidity: ${marketStructure.sweep === "NONE" ? "no confirmed stop sweep" : `${marketStructure.sweep.replaceAll("_", " ").toLowerCase()} swept and rejected`}; ${marketStructure.liquidity.length} clustered equal-high/low levels.`,
    ...marketStructure.zones.map(zone => `${zone.direction} ${zone.kind === "FVG" ? "fair-value gap" : zone.direction === "RISE" ? "demand order block" : "supply order block"} ${zone.low.toFixed(5)}–${zone.high.toFixed(5)}.`),
    "Volume is unavailable from this Deriv candle feed; tick count is not traded volume.",
    /^1HZ|^R_/.test(input.market) ? "Synthetic-index market; forex session weighting is not applied." : "Session weighting is unavailable for this symbol; no session adjustment is applied.",
    `RISE technical confluence ${rise.qualityScore}/100; this is not a probability or a guarantee.`,
    `FALL technical confluence ${fall.qualityScore}/100; this is not a probability or a guarantee.`,
  ];
  const chartDirection = input.centralDirection;
  const chartDrawings = drawings.filter(drawing => /^scan-MAJOR_(SUPPORT|RESISTANCE)-/.test(drawing.id)
    || (chartDirection === "RISE" || chartDirection === "FALL") && new RegExp(`^scan-${chartDirection}-(zone|invalidation|target)-`).test(drawing.id));
  return { market: input.market, scannedAt: now, durationMinutes, currentPrice: current, timeframeSeconds: input.timeframeSeconds, forecastTimeframeSeconds: input.forecastTimeframeSeconds ?? input.timeframeSeconds, tickCount: ticks.length, candleCount: candles.length, analyzedTimeframes: input.analyzedTimeframes ?? [input.timeframeSeconds], trend, support, resistance, structure, marketStructure, momentum, approachingLevel, breakout, reversal, setups: { RISE: rise, FALL: fall }, drawings: chartDrawings, findings, expiresAt };
}
