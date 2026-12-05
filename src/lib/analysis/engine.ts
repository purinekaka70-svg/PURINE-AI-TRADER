export type Direction = "RISE" | "FALL" | "WAIT";
export type Analysis = {
  direction: Direction;
  evidenceScore: number;
  risk: "low" | "moderate" | "high" | "unassessed";
  momentumBps: number | null;
  trendBps: number | null;
  volatilityBps: number | null;
  volatilityRatio: number | null;
  anomalyZ: number | null;
  support: number | null;
  resistance: number | null;
  evidence: string[];
  rejectionReasons: string[];
  invalidation: string[];
};
export type RuleConfig = { trendVolMultiplier: number; volatilitySpikeMultiplier: number; anomalyZThreshold: number };
export const DEFAULT_RULE_CONFIG: RuleConfig = { trendVolMultiplier: 2, volatilitySpikeMultiplier: 2.5, anomalyZThreshold: 3 };

function mean(xs: number[]) { return xs.reduce((a, b) => a + b, 0) / xs.length; }
function deviation(xs: number[]) {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((sum, x) => sum + (x - m) ** 2, 0) / (xs.length - 1));
}

/** Deterministic, uncalibrated rules. It is deliberately conservative and emits WAIT until enough ticks exist. */
export function analyzeTicks(prices: number[], config: RuleConfig = DEFAULT_RULE_CONFIG): Analysis {
  const p = prices.filter(Number.isFinite).filter(x => x > 0).slice(-120);
  if (p.length < 40) return { direction: "WAIT", evidenceScore: 0, risk: "unassessed", momentumBps: null, trendBps: null, volatilityBps: null, volatilityRatio: null, anomalyZ: null, support: null, resistance: null, evidence: [], rejectionReasons: [`Need at least 40 valid ticks; currently have ${p.length}.`], invalidation: ["Continue collecting valid market ticks."] };
  const returns = p.slice(1).map((x, i) => Math.log(x / p[i]));
  const trendBps = (p.at(-1)! / p.at(-21)! - 1) * 10000;
  const momentumBps = (p.at(-1)! / p.at(-6)! - 1) * 10000;
  const baseVol = deviation(returns.slice(-40, -10));
  const shortVol = deviation(returns.slice(-10));
  const volatilityBps = shortVol * 10000;
  const volatilityRatio = baseVol > 1e-12 ? shortVol / baseVol : null;
  const recentMean = mean(returns.slice(-31, -1));
  const recentSd = deviation(returns.slice(-31, -1));
  const anomalyZ = recentSd > 1e-12 ? (returns.at(-1)! - recentMean) / recentSd : 0;
  const window = p.slice(-40);
  const support = Math.min(...window);
  const resistance = Math.max(...window);
  const enoughMovement = baseVol > 0 && Math.abs(trendBps) > baseVol * 10000 * config.trendVolMultiplier;
  const sameDirection = Math.sign(trendBps) !== 0 && Math.sign(trendBps) === Math.sign(momentumBps);
  const volatilitySpike = volatilityRatio !== null && volatilityRatio >= config.volatilitySpikeMultiplier;
  const anomalous = Math.abs(anomalyZ) >= config.anomalyZThreshold;
  const evidence: string[] = [
    `20-tick net movement: ${trendBps.toFixed(2)} bps.`,
    `5-tick momentum: ${momentumBps.toFixed(2)} bps.`,
    `Recent tick-return volatility: ${volatilityBps.toFixed(2)} bps standard deviation.`,
    `40-tick observed range: ${support}–${resistance}.`,
  ];
  if (volatilityRatio !== null) evidence.push(`Short-term volatility / recent baseline: ${volatilityRatio.toFixed(2)}×.`);
  if (anomalous) evidence.push(`Latest tick return is an outlier (${anomalyZ.toFixed(2)} standard deviations from recent returns).`);
  const rejectionReasons: string[] = [];
  if (!enoughMovement) rejectionReasons.push("Trend movement has not cleared the volatility-scaled minimum.");
  if (!sameDirection) rejectionReasons.push("Short momentum does not align with the 20-tick direction.");
  if (volatilitySpike) rejectionReasons.push("Short-term volatility is at least 2.5× its recent baseline.");
  if (anomalous) rejectionReasons.push("A recent tick is statistically unusual; wait for conditions to normalize.");
  const direction: Direction = enoughMovement && sameDirection && !volatilitySpike && !anomalous ? (trendBps > 0 ? "RISE" : "FALL") : "WAIT";
  const evidenceScore = direction === "WAIT" ? 0 : Math.min(90, 50 + Math.round(Math.min(Math.abs(trendBps) / Math.max(baseVol * 10000 * config.trendVolMultiplier, 0.01), 2) * 12) + 10);
  const risk = baseVol <= 1e-12 ? "unassessed" : anomalous || volatilitySpike ? "high" : volatilityRatio !== null && volatilityRatio > 1.5 ? "moderate" : "low";
  const invalidation = direction === "WAIT" ? ["A new signal requires a fresh 40-tick sample and aligned evidence."] : ["Invalid if the next 5-tick momentum reverses sign.", "Invalid if a 3σ tick-return anomaly or a 2.5× volatility expansion appears."];
  return { direction, evidenceScore, risk, momentumBps, trendBps, volatilityBps, volatilityRatio, anomalyZ, support, resistance, evidence, rejectionReasons, invalidation };
}
