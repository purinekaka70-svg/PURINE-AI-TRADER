export type Direction = "RISE" | "FALL" | "WAIT";
export type RuleConfig = { trendVolMultiplier: number; volatilitySpikeMultiplier: number; anomalyZThreshold: number };
export type TickObservation = { quote: number; epoch: number };
export type CandleObservation = { epoch: number; open: number; high: number; low: number; close: number };
export const DEFAULT_RULE_CONFIG: RuleConfig = { trendVolMultiplier: 2, volatilitySpikeMultiplier: 2.5, anomalyZThreshold: 3 };
export type Analysis = {
  direction: Direction; directionBasis: "CONTRACT_HORIZON" | "SHORT_TERM"; risk: "low" | "moderate" | "high" | "unassessed"; evidenceScore: number;
  trendBps: number | null; momentumBps: number | null; volatilityBps: number | null; volatilityRatio: number | null; anomalyZ: number | null;
  support: number | null; resistance: number | null; evidence: string[]; rejectionReasons: string[]; invalidation: string[];
  emaFast: number | null; emaSlow: number | null; ema50: number | null; macd: number | null; macdSignal: number | null; bollingerPosition: number | null; trendStrength: number | null; falseBreakout: boolean; rsi14: number | null; atrPct: number | null; structure: string; candlePattern: string;
  candleCount: number; tickActivity: number | null; historicalHourBps: number | null; historicalDayBps: number | null;
  explanation: string; monitorNext: string;
};
const mean = (a: number[]) => a.length ? a.reduce((s, n) => s + n, 0) / a.length : 0;
const sd = (a: number[]) => { const m = mean(a); return Math.sqrt(mean(a.map(x => (x - m) ** 2))); };
const bps = (a: number, b: number) => a > 0 && Number.isFinite(b) ? (b / a - 1) * 10000 : null;
function ema(values: number[], period: number) { const alpha = 2 / (period + 1); return values.slice(1).reduce((v, x) => alpha * x + (1 - alpha) * v, values[0] ?? 0); }
function emaValues(values: number[], period: number) {
  if (!values.length) return [];
  const alpha = 2 / (period + 1), result = [values[0]];
  for (const value of values.slice(1)) result.push(alpha * value + (1 - alpha) * result.at(-1)!);
  return result;
}
function rsi(values: number[]) {
  if (values.length < 15) return null;
  const changes = values.slice(-15).slice(1).map((x, i) => x - values.slice(-15)[i]);
  const up = mean(changes.map(x => Math.max(0, x))), down = mean(changes.map(x => Math.max(0, -x)));
  return down === 0 ? (up > 0 ? 100 : 50) : 100 - 100 / (1 + up / down);
}
function validCandles(input: CandleObservation[]) {
  return input.filter(c => Number.isInteger(c.epoch) && [c.open,c.high,c.low,c.close].every(Number.isFinite) && c.low > 0 && c.high >= Math.max(c.open,c.close,c.low) && c.low <= Math.min(c.open,c.close,c.high)).sort((a,b)=>a.epoch-b.epoch).slice(-500);
}
export function analyzeMarketData(input: { ticks: TickObservation[]; candles: CandleObservation[]; historicalTicks?: TickObservation[]; config?: RuleConfig; contractHorizon?: boolean; contractHorizonMinutes?: number }): Analysis {
  const config = input.config ?? DEFAULT_RULE_CONFIG;
  // Deriv normally returns chronological observations, but persisted/replayed
  // inputs can arrive out of order. Sort before calculating windows so the
  // latest 120 observations and momentum features are time-correct.
  const ticks = input.ticks.filter(t=>Number.isFinite(t.quote)&&t.quote>0&&Number.isInteger(t.epoch)).sort((a,b)=>a.epoch-b.epoch).slice(-120);
  const quotes = ticks.map(t=>t.quote), returns = quotes.slice(1).map((v,i)=>(v/quotes[i]-1)*10000);
  const recent = returns.slice(-5), baseline = returns.slice(0,-5);
  const trendBps = quotes.length >= 21 ? bps(quotes.at(-21)!,quotes.at(-1)!) : null;
  const momentumBps = quotes.length >= 6 ? bps(quotes.at(-6)!,quotes.at(-1)!) : null;
  const volatilityBps = returns.length >= 10 ? sd(returns) : null;
  const volatilityRatio = baseline.length >= 10 && sd(baseline)>0 ? sd(recent)/sd(baseline) : null;
  const anomalyZ = returns.length >= 12 && sd(returns.slice(0,-1))>0 ? (returns.at(-1)!-mean(returns.slice(0,-1)))/sd(returns.slice(0,-1)) : null;
  const candles = validCandles(input.candles), closes = candles.map(c=>c.close);
  const emaFast = closes.length>=9 ? ema(closes.slice(-60),9) : null, emaSlow = closes.length>=21 ? ema(closes.slice(-60),21) : null;
  const ema50 = closes.length>=50 ? ema(closes.slice(-150),50) : null;
  const recentCloses = closes.slice(-100), fastMacd = emaValues(recentCloses,12), slowMacd = emaValues(recentCloses,26);
  const macdValues = fastMacd.map((value,index)=>value-slowMacd[index]);
  const macd = recentCloses.length >= 26 ? macdValues.at(-1)! : null;
  const macdSignal = macdValues.length >= 34 ? ema(macdValues.slice(-40),9) : null;
  const band = closes.slice(-20), bandMean = band.length === 20 ? mean(band) : null;
  const bandDeviation = bandMean === null ? null : sd(band);
  const bollingerPosition = bandMean === null || !bandDeviation ? null : (closes.at(-1)! - (bandMean - 2 * bandDeviation)) / (4 * bandDeviation);
  const trendStrength = closes.length >= 21 ? Math.abs(closes.at(-1)! / closes.at(-21)! - 1) * 100 : null;
  const rsi14 = rsi(closes);
  const ranges = candles.slice(1).map((c,i)=>Math.max(c.high-c.low,Math.abs(c.high-candles[i].close),Math.abs(c.low-candles[i].close)));
  const atr = ranges.length>=14 ? mean(ranges.slice(-14)) : null, atrPct = atr!==null&&closes.at(-1)!>0 ? atr/closes.at(-1)!*100 : null;
  const last = candles.at(-1), prev = candles.at(-2);
  const body = last ? Math.abs(last.close-last.open) : 0, span = last ? last.high-last.low : 0;
  const candlePattern = !last ? "unavailable" : span===0 || body/span<0.12 ? "small-body / indecision" : prev && last.close>last.open && prev.close<prev.open && last.close>=prev.open && last.open<=prev.close ? "bullish engulfing" : prev && last.close<last.open && prev.close>prev.open && last.open>=prev.close && last.close<=prev.open ? "bearish engulfing" : last.close>last.open ? "bullish close" : "bearish close";
  const recentStructure = candles.slice(-10), priorStructure = candles.slice(-20, -10);
  const higherHighs = recentStructure.length === 10 && priorStructure.length === 10 && Math.max(...recentStructure.map(c => c.high)) > Math.max(...priorStructure.map(c => c.high));
  const higherLows = recentStructure.length === 10 && priorStructure.length === 10 && Math.min(...recentStructure.map(c => c.low)) > Math.min(...priorStructure.map(c => c.low));
  const lowerHighs = recentStructure.length === 10 && priorStructure.length === 10 && Math.max(...recentStructure.map(c => c.high)) < Math.max(...priorStructure.map(c => c.high));
  const lowerLows = recentStructure.length === 10 && priorStructure.length === 10 && Math.min(...recentStructure.map(c => c.low)) < Math.min(...priorStructure.map(c => c.low));
  const structure = candles.length < 6 ? "insufficient history"
    : candles.slice(-6).at(-1)!.high > Math.max(...candles.slice(-6, -1).map(c => c.high)) ? "higher-high breakout"
      : candles.slice(-6).at(-1)!.low < Math.min(...candles.slice(-6, -1).map(c => c.low)) ? "lower-low breakdown"
        : higherHighs && higherLows ? "higher highs and higher lows"
          : lowerHighs && lowerLows ? "lower highs and lower lows" : "range / mixed";
  const previousWindow = candles.slice(-8,-2);
  const falseBreakout = candles.length >= 8 && ((candles.at(-2)!.close > Math.max(...previousWindow.map(c=>c.high)) && last!.close < candles.at(-2)!.close)
    || (candles.at(-2)!.close < Math.min(...previousWindow.map(c=>c.low)) && last!.close > candles.at(-2)!.close));
  const historicalTicks=(input.historicalTicks??[]).filter(t=>Number.isFinite(t.quote)&&t.quote>0).sort((a,b)=>a.epoch-b.epoch);
  const histAt=(age:number)=>{const now=ticks.at(-1)?.epoch??0,target=now-age,old=historicalTicks.filter(t=>t.epoch<=target).at(-1),current=historicalTicks.filter(t=>t.epoch<=now).at(-1);return old&&current&&target-old.epoch<=120&&now-current.epoch<=60?bps(old.quote,current.quote):null;};
  const historicalHourBps=histAt(3600), historicalDayBps=histAt(86400);
  const evidence:string[]=[], rejectionReasons:string[]=[];
  if(trendBps!==null&&Math.abs(trendBps)>0)evidence.push(`Recent 20-tick movement ${trendBps.toFixed(2)} bps.`);
  if(emaFast!==null&&emaSlow!==null)evidence.push(`Candle EMA(9/21): ${emaFast>emaSlow?"fast above slow":"fast below slow"}.`);
  if(ema50!==null)evidence.push(`EMA(50): ${closes.at(-1)!>ema50?"price above":"price below"} the long trend average.`);
  if(macd!==null&&macdSignal!==null)evidence.push(`MACD ${macd>=macdSignal?"above":"below"} its signal line.`);
  if(bollingerPosition!==null)evidence.push(`Bollinger position ${(bollingerPosition*100).toFixed(0)}% through the 20-candle band.`);
  if(rsi14!==null)evidence.push(`14-candle RSI ${rsi14.toFixed(1)}.`);
  if(candlePattern!=="unavailable")evidence.push(`Latest candle: ${candlePattern}.`);
  if(structure!=="insufficient history")evidence.push(`Price structure: ${structure}.`);
  if(historicalHourBps!==null)evidence.push(`Stored one-hour change ${historicalHourBps.toFixed(2)} bps (longer-horizon context).`);
  if(historicalDayBps!==null)evidence.push(`Stored one-day change ${historicalDayBps.toFixed(2)} bps (longer-horizon context).`);
  const reasons:string[]=[];
  if(ticks.length<40)reasons.push("At least 40 recent ticks are required.");
  if(candles.length<30)reasons.push("At least 30 valid candles are required for multi-timeframe confirmation.");
  if(volatilityRatio!==null&&volatilityRatio>=config.volatilitySpikeMultiplier)reasons.push("Recent tick volatility is sharply elevated.");
  if(anomalyZ!==null&&Math.abs(anomalyZ)>=config.anomalyZThreshold)reasons.push("Latest tick return is an outlier versus this sample.");
  const atrVolatilityLimitPct = input.contractHorizon ? 0.6 * Math.sqrt(Math.max(1, input.contractHorizonMinutes ?? 1)) : 0.6;
  if(atrPct!==null&&atrPct>atrVolatilityLimitPct)reasons.push(`Candle ATR exceeds the ${input.contractHorizonMinutes ?? 1}-minute horizon volatility limit; wait for volatility to settle.`);
  const signs=[trendBps,momentumBps].map(v=>v===null?0:Math.sign(v)), candleTrend=emaFast!==null&&emaSlow!==null?Math.sign(emaFast-emaSlow):0;
  const coreSigns = input.contractHorizon
    ? [candleTrend, emaSlow !== null && ema50 !== null ? Math.sign(emaSlow - ema50) : 0, macd !== null && macdSignal !== null ? Math.sign(macd - macdSignal) : 0].filter(value => value !== 0)
    : [signs[0],signs[1],candleTrend].filter(value=>value!==0);
  const upVotes=coreSigns.filter(value=>value>0).length, downVotes=coreSigns.filter(value=>value<0).length;
  const directionSign=upVotes>=2?1:downVotes>=2?-1:0;
  const aligned=directionSign!==0;
  if(!aligned)reasons.push("The 20-tick trend, 5-tick momentum, and candle EMA have no two-signal majority.");
  else if(coreSigns.some(value=>value!==directionSign))evidence.push(input.contractHorizon
    ? `Contract-horizon candle trend signals favor ${directionSign>0?"RISE":"FALL"}; one is mixed, so entry confirmation is still required.`
    : `Two of three short-term signals favor ${directionSign>0?"RISE":"FALL"}; one is mixed, so entry confirmation is still required.`);
  if (input.contractHorizon) evidence.push("Forecast direction uses completed candles at the selected contract horizon; live ticks are reserved for current entry timing.");
  if(historicalHourBps!==null&&Math.sign(historicalHourBps)!==directionSign)evidence.push("One-hour movement opposes the short-term bias; treated as context for this contract horizon.");
  if(historicalDayBps!==null&&Math.sign(historicalDayBps)!==directionSign)evidence.push("One-day movement opposes the short-term bias; treated as context for this contract horizon.");
  if(rsi14!==null&&((directionSign>0&&rsi14>=75)||(directionSign<0&&rsi14<=25)))evidence.push(`RSI ${rsi14.toFixed(1)} is extended; wait for the bounded continuation entry rather than chasing price.`);
  if(falseBreakout)reasons.push("A breakout attempt was rejected by the latest candle; wait for confirmation.");
  if(ema50!==null&&emaSlow!==null&&emaFast!==null&&Math.sign(emaSlow-ema50)!==Math.sign(emaFast-emaSlow))evidence.push("Short and long candle averages disagree; the long average is context, not an automatic veto.");
  if(macd!==null&&macdSignal!==null&&Math.sign(macd-macdSignal)!==directionSign)evidence.push("MACD disagrees with the short-term bias; require price and candle confirmation.");
  if(bollingerPosition!==null&&((directionSign>0&&bollingerPosition>0.98)||(directionSign<0&&bollingerPosition<0.02)))evidence.push("Price is extended beyond the outer Bollinger band; monitor for a pullback.");
  if(!reasons.length&&ticks.length>=40&&candles.length>=30&&aligned){
    if(directionSign>0&&(structure==="higher-high breakout"||structure==="higher highs and higher lows")) evidence.push("Trend and candle structure agree on upward pressure.");
    else if(directionSign<0&&(structure==="lower-low breakdown"||structure==="lower highs and lower lows")) evidence.push("Trend and candle structure agree on downward pressure.");
    else if (directionSign > 0 && emaFast! > emaSlow! && closes.at(-1)! >= emaFast! && momentumBps! > 0 && candlePattern.startsWith("bullish")) evidence.push("Tick momentum, candle averages, and the latest bullish candle confirm upward continuation.");
    else if (directionSign < 0 && emaFast! < emaSlow! && closes.at(-1)! <= emaFast! && momentumBps! < 0 && candlePattern.startsWith("bearish")) evidence.push("Tick momentum, candle averages, and the latest bearish candle confirm downward continuation.");
    else reasons.push("A candle structure confirmation is missing.");
  }
  if(reasons.length)rejectionReasons.push(...reasons);
  const confirmed=reasons.length===0, direction:Direction=confirmed?(directionSign>0?"RISE":"FALL"):"WAIT";
  const risk:Analysis["risk"]=ticks.length<40||candles.length<30?"unassessed":(volatilityRatio!==null&&volatilityRatio>=2||Math.abs(anomalyZ??0)>=2.5|| (atrPct??0)>atrVolatilityLimitPct)?"high":reasons.length?"moderate":"low";
  // This is an uncalibrated technical score, and only directional when all
  // entry rules pass. Generic observations must never make WAIT look strong.
  const score=confirmed?Math.min(90, evidence.length*12+(aligned?18:0)+(structure!=="range / mixed"&&structure!=="insufficient history"?12:0)):0;
  const explanation = confirmed
    ? input.contractHorizon
      ? `A rule-based ${direction.toLowerCase()} forecast aligns across completed candles for the selected contract horizon and passes current entry checks. This is an uncalibrated observation, not a probability.`
      : `A rule-based ${direction.toLowerCase()} setup meets the current tick, candle trend, and structure checks. This is an uncalibrated observation, not a probability.`
    : `WAIT because ${reasons.join(" ")}${aligned ? ` The short-term bias is ${directionSign > 0 ? "RISE" : "FALL"}, but a confirming candle and bounded entry are still required.` : ""}`;
  return {
    direction, directionBasis: input.contractHorizon ? "CONTRACT_HORIZON" : "SHORT_TERM", risk, evidenceScore: score, trendBps, momentumBps, volatilityBps, volatilityRatio, anomalyZ,
    support: quotes.length >= 40 ? Math.min(...quotes.slice(-40)) : null,
    resistance: quotes.length >= 40 ? Math.max(...quotes.slice(-40)) : null,
    evidence, rejectionReasons,
    invalidation: confirmed ? [
      `Reassess if price closes back through the latest ${direction === "RISE" ? "higher-high" : "lower-low"} structure.`,
      `Reassess if EMA(9) crosses EMA(21) against ${direction.toLowerCase()} direction.`,
    ] : [],
    emaFast, emaSlow, ema50, macd, macdSignal, bollingerPosition, trendStrength, falseBreakout,
    rsi14, atrPct, structure, candlePattern, candleCount: candles.length,
    tickActivity: ticks.length >= 2 ? (ticks.at(-1)!.epoch - ticks[0].epoch) / Math.max(1, ticks.length - 1) : null,
    historicalHourBps, historicalDayBps, explanation,
    monitorNext: "Wait for the next candle close and re-evaluate; no order is placed.",
  };
}
export function analyzeTicks(quotes:number[],config:RuleConfig=DEFAULT_RULE_CONFIG):Analysis {
  const now=Math.floor(Date.now()/1000), ticks=quotes.slice(-120).map((quote,i)=>({quote,epoch:now-quotes.length+i}));
  return analyzeMarketData({ticks,candles:[],config});
}
