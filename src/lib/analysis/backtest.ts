import type { Direction, RuleConfig } from "./engine";

export type HistoricalTick = { quote: number; epoch: number };
export const RULE_CANDIDATES: { id: string; config: RuleConfig }[] = [
  { id: "rules-v1-conservative", config: { trendVolMultiplier: 2.5, volatilitySpikeMultiplier: 2.2, anomalyZThreshold: 2.8 } },
  { id: "rules-v1-baseline", config: { trendVolMultiplier: 2, volatilitySpikeMultiplier: 2.5, anomalyZThreshold: 3 } },
  { id: "rules-v1-permissive", config: { trendVolMultiplier: 1.7, volatilitySpikeMultiplier: 3, anomalyZThreshold: 3.2 } },
];

type Sample = { direction: Direction; correct: boolean; epoch: number };
type Summary = { totalSignals: number; resolvedDirectional: number; correctDirectional: number; directionalHitRate: number | null; coveragePct: number; maxConsecutiveLosses: number };
function summarize(samples: Sample[], totalWindows: number): Summary {
  const directional = samples.filter(s => s.direction !== "WAIT");
  const correct = directional.filter(s => s.correct).length;
  let streak = 0;
  let maxStreak = 0;
  for (const sample of directional) {
    streak = sample.correct ? 0 : streak + 1;
    maxStreak = Math.max(maxStreak, streak);
  }
  return { totalSignals: samples.length, resolvedDirectional: directional.length, correctDirectional: correct, directionalHitRate: directional.length ? correct / directional.length : null, coveragePct: totalWindows ? directional.length / totalWindows * 100 : 0, maxConsecutiveLosses: maxStreak };
}
function tickOnlyDirection(quotes: number[], config: RuleConfig): Direction {
  if (quotes.length < 40) return "WAIT";
  const returns = quotes.slice(1).map((quote, i) => (quote / quotes[i] - 1) * 10000);
  const trend = (quotes.at(-1)! / quotes.at(-21)! - 1) * 10000;
  const momentum = (quotes.at(-1)! / quotes.at(-6)! - 1) * 10000;
  const recent = returns.slice(-5), baseline = returns.slice(0, -5);
  const avg = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const std = (values: number[]) => { const center = avg(values); return Math.sqrt(avg(values.map(value => (value-center) ** 2))); };
  if (baseline.length < 10 || Math.sign(trend) === 0 || Math.sign(trend) !== Math.sign(momentum)) return "WAIT";
  if (std(baseline) > 0 && std(recent) / std(baseline) >= config.volatilitySpikeMultiplier) return "WAIT";
  if (std(returns.slice(0,-1)) > 0 && Math.abs((returns.at(-1)!-avg(returns.slice(0,-1)))/std(returns.slice(0,-1))) >= config.anomalyZThreshold) return "WAIT";
  return Math.abs(trend) >= std(returns) * config.trendVolMultiplier ? (trend > 0 ? "RISE" : "FALL") : "WAIT";
}
function scoreRange(ticks: HistoricalTick[], start: number, end: number, config: RuleConfig): { summary: Summary; from: number | null; to: number | null } {
  const samples: Sample[] = [];
  let windows = 0;
  // Use non-overlapping ten-tick horizons; never use future data in a feature window.
  for (let i = Math.max(start, 40); i + 10 < end; i += 10) {
    const direction = tickOnlyDirection(ticks.slice(i - 120, i).map(t => t.quote), config);
    const entry = ticks[i - 1].quote;
    const exit = ticks[i + 9].quote;
    if (!Number.isFinite(entry) || !Number.isFinite(exit) || entry <= 0) continue;
    const correct = direction === "WAIT" || (direction === "RISE" ? exit > entry : exit < entry);
    samples.push({ direction, correct: direction === "WAIT" ? false : correct, epoch: ticks[i - 1].epoch });
    windows++;
  }
  return { summary: summarize(samples, windows), from: samples[0]?.epoch ?? null, to: samples.at(-1)?.epoch ?? null };
}

/** Single chronological train/holdout tick benchmark; it does not emulate live candle checks. */
export function runWalkForwardBacktest(ticks: HistoricalTick[]) {
  const usable = ticks.filter(t => Number.isFinite(t.quote) && t.quote > 0 && Number.isInteger(t.epoch)).sort((a, b) => a.epoch - b.epoch);
  const split = Math.floor(usable.length * 0.7);
  if (usable.length < 250 || split < 150 || usable.length - split < 75) throw new Error("At least 250 stored ticks are required for a chronological 70/30 train/holdout evaluation.");
  const training = RULE_CANDIDATES.map(candidate => ({ id: candidate.id, result: scoreRange(usable, 0, split, candidate.config).summary }));
  const selected = [...training].sort((a, b) => (b.result.directionalHitRate ?? -1) - (a.result.directionalHitRate ?? -1) || b.result.resolvedDirectional - a.result.resolvedDirectional)[0];
  const candidate = RULE_CANDIDATES.find(item => item.id === selected.id)!;
  const holdout = scoreRange(usable, split, usable.length, candidate.config);
  return {
    strategyVersion: "tick-benchmark-v1-train-holdout",
    selectedCandidate: candidate.id,
    selectionRule: "Highest training directional hit rate; tie-break by resolved directional sample count.",
    training: { ...selected.result, fromEpoch: usable[40]?.epoch ?? null, toEpoch: usable[split - 1]?.epoch ?? null },
    holdout: { ...holdout.summary, fromEpoch: usable[split]?.epoch ?? null, toEpoch: usable.at(-1)?.epoch ?? null },
    candidateTraining: training,
    sampleCount: usable.length,
    limitations: ["This is a single chronological train/holdout split, not repeated walk-forward folds.", "This tick-only benchmark does not run the live multi-evidence candle, EMA, RSI, or structure checks.", "Directional outcomes are measured ten observed ticks ahead; this is not simulated contract P/L.", "No payout, spread, fees, slippage, latency, execution failures, or stake sizing are modeled.", "The holdout is historical and does not establish future performance or profitability.", "This report does not activate or modify a live strategy."],
  };
}
