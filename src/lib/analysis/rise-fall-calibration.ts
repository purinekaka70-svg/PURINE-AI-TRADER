export type DirectionalOutcome = {
  direction: "RISE" | "FALL" | "WAIT";
  outcome: "win" | "loss" | "neutral" | null;
  evaluatedEpoch: number;
};

export type EmpiricalRate = {
  probability: number | null;
  lowerBound95: number | null;
  wins: number;
  samples: number;
  calibrated: boolean;
};

const MIN_CALIBRATION_SAMPLES = 30;

function wilsonLowerBound(wins: number, samples: number) {
  const z = 1.96;
  const p = wins / samples;
  const denominator = 1 + z * z / samples;
  const center = p + z * z / (2 * samples);
  const margin = z * Math.sqrt((p * (1 - p) + z * z / (4 * samples)) / samples);
  return Math.max(0, (center - margin) / denominator);
}

/**
 * Estimates observed hit rates from prior, fully matured signals for one
 * horizon. Overlapping labels are thinned to one sample per contract duration
 * so the same price move cannot masquerade as many independent outcomes.
 */
export function estimateEmpiricalDirectionalRates(
  outcomes: DirectionalOutcome[],
  durationMinutes: number,
  asOfEpoch: number,
): Record<"RISE" | "FALL", EmpiricalRate> {
  const horizon = durationMinutes * 60;
  const result = {} as Record<"RISE" | "FALL", EmpiricalRate>;

  for (const direction of ["RISE", "FALL"] as const) {
    const eligible = outcomes
      .filter(row => row.direction === direction
        && (row.outcome === "win" || row.outcome === "loss")
        && Number.isInteger(row.evaluatedEpoch)
        && row.evaluatedEpoch + horizon <= asOfEpoch)
      .sort((a, b) => b.evaluatedEpoch - a.evaluatedEpoch);
    const independent: DirectionalOutcome[] = [];
    let lastEpoch = Number.POSITIVE_INFINITY;
    for (const row of eligible) {
      if (lastEpoch - row.evaluatedEpoch < horizon) continue;
      independent.push(row);
      lastEpoch = row.evaluatedEpoch;
      if (independent.length >= 500) break;
    }
    const wins = independent.filter(row => row.outcome === "win").length;
    const samples = independent.length;
    const calibrated = samples >= MIN_CALIBRATION_SAMPLES;
    result[direction] = {
      probability: calibrated ? wins / samples : null,
      lowerBound95: calibrated ? wilsonLowerBound(wins, samples) : null,
      wins,
      samples,
      calibrated,
    };
  }
  return result;
}

export function evaluateFixedPayoutExpectedValue(input: {
  probabilityLowerBound: number;
  stake: number;
  payout: number;
}) {
  const { probabilityLowerBound, stake, payout } = input;
  if (![probabilityLowerBound, stake, payout].every(Number.isFinite)
      || probabilityLowerBound < 0 || probabilityLowerBound > 1 || stake <= 0 || payout <= stake) return null;
  const breakEvenProbability = stake / payout;
  const expectedValue = probabilityLowerBound * payout - stake;
  return { breakEvenProbability, expectedValue, positive: expectedValue > 0 };
}
