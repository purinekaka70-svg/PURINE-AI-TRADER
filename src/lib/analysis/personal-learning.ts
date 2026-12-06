import type { Direction } from "./engine.ts";
import type { CentralDecision } from "./decision.ts";

export type PersonalTradeFeedback = {
  direction: "RISE" | "FALL";
  result: "win" | "loss";
};

export type PersonalDirectionHistory = {
  wins: number;
  losses: number;
  samples: number;
  winRate: number | null;
  learningActive: boolean;
};

export type PersonalLearning = Record<"RISE" | "FALL", PersonalDirectionHistory> & {
  minimumSamples: number;
  source: "completed manual journal trades";
  available: boolean;
};

export const PERSONAL_LEARNING_MIN_SAMPLES = 12;
const LOW_PERSONAL_WIN_RATE = 0.4;

export function summarizePersonalTradeFeedback(rows: PersonalTradeFeedback[], available = true): PersonalLearning {
  const directions = {} as Record<"RISE" | "FALL", PersonalDirectionHistory>;
  for (const direction of ["RISE", "FALL"] as const) {
    const matching = rows.filter(row => row.direction === direction && (row.result === "win" || row.result === "loss"));
    const wins = matching.filter(row => row.result === "win").length;
    const losses = matching.length - wins;
    directions[direction] = {
      wins,
      losses,
      samples: matching.length,
      winRate: matching.length ? wins / matching.length : null,
      learningActive: matching.length >= PERSONAL_LEARNING_MIN_SAMPLES,
    };
  }
  return { ...directions, minimumSamples: PERSONAL_LEARNING_MIN_SAMPLES, source: "completed manual journal trades", available };
}

/** A poor personal record can pause that market direction after enough logged trades. */
export function applyPersonalLearningGuard(decision: CentralDecision, learning: PersonalLearning): CentralDecision {
  if (decision.direction !== "RISE" && decision.direction !== "FALL") return decision;
  const history = learning[decision.direction];
  if (!history.learningActive || history.winRate === null || history.winRate >= LOW_PERSONAL_WIN_RATE) return decision;
  const reason = `Your journal has ${history.wins} wins from ${history.samples} completed ${decision.direction} trades for this market. This direction is paused by your personal history until results improve.`;
  return {
    ...decision,
    direction: "WAIT" as Direction,
    contractParameters: null,
    rejectionReasons: [...new Set([...decision.rejectionReasons, reason])],
    explanation: `WAIT - NO TRADE. ${reason}`,
    riskAssessment: { ...decision.riskAssessment, executionEligible: false },
  };
}
