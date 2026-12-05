import { analyzeTicks, type Direction, type RuleConfig } from "./engine";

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
function scoreRange(ticks: HistoricalTick[], start: number, end: number, config: RuleConfig): { summary: Summary; from: number | null; to: number | null } {
  const samples: Sample[] = [];
  let windows = 0;
  // Use non-overlapping ten-tick horizons; never use future data in a feature window.
  for (let i = Math.max(start, 40); i + 10 < end; i += 10) {
    const analysis = analyzeTicks(ticks.slice(i - 120, i).map(t => t.quote), config);
    const entry = ticks[i - 1].quote;
    const exit = ticks[i + 9].quote;
    if (!Number.isFinite(entry) || !Number.isFinite(exit) || entry <= 0) continue;
    const correct = analysis.direction === "WAIT" || (analysis.direction === "RISE" ? exit > entry : exit < entry);
    samples.push({ direction: analysis.direction, correct: analysis.direction === "WAIT" ? false : correct, epoch: ticks[i - 1].epoch });
    windows++;
  }
  return { summary: summarize(samples, windows), from: samples[0]?.epoch ?? null, to: samples.at(-1)?.epoch ?? null };
}

/** Chronological train/holdout evaluation; results are descriptive and never alter live decisions. */
export function runWalkForwardBacktest(ticks: HistoricalTick[]) {
  const usable = ticks.filter(t => Number.isFinite(t.quote) && t.quote > 0 && Number.isInteger(t.epoch)).sort((a, b) => a.epoch - b.epoch);
  const split = Math.floor(usable.length * 0.7);
  if (usable.length < 250 || split < 150 || usable.length - split < 75) throw new Error("At least 250 stored ticks are required for a 70/30 walk-forward evaluation.");
  const training = RULE_CANDIDATES.map(candidate => ({ id: candidate.id, result: scoreRange(usable, 0, split, candidate.config).summary }));
  const selected = [...training].sort((a, b) => (b.result.directionalHitRate ?? -1) - (a.result.directionalHitRate ?? -1) || b.result.resolvedDirectional - a.result.resolvedDirectional)[0];
  const candidate = RULE_CANDIDATES.find(item => item.id === selected.id)!;
  const holdout = scoreRange(usable, split, usable.length, candidate.config);
  return {
    strategyVersion: "rules-v1-walkforward-1",
    selectedCandidate: candidate.id,
    selectionRule: "Highest training directional hit rate; tie-break by resolved directional sample count.",
    training: { ...selected.result, fromEpoch: usable[40]?.epoch ?? null, toEpoch: usable[split - 1]?.epoch ?? null },
    holdout: { ...holdout.summary, fromEpoch: usable[split]?.epoch ?? null, toEpoch: usable.at(-1)?.epoch ?? null },
    candidateTraining: training,
    sampleCount: usable.length,
    limitations: ["Directional outcomes are measured ten observed ticks ahead; this is not simulated contract P/L.", "No payout, spread, fees, slippage, latency, execution failures, or stake sizing are modeled.", "The holdout is historical and does not establish future performance or profitability.", "This report does not activate or modify a live strategy."],
  };
}
