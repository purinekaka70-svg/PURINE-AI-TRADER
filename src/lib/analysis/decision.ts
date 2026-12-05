import type { Analysis, Direction } from "@/lib/analysis/engine";

export type VerificationStatus = "VERIFIED" | "DISAGREEMENT" | "UNKNOWN" | "NOT_SHARED";
export type PerformanceContext = {
  availability: "VERIFIED" | "UNKNOWN";
  resolvedDirectionalSignals: number;
  correctDirectionalSignals: number;
  directionalHitRate: number | null;
  verifiedDemoContracts?: number;
  realizedDemoProfitLoss?: number | null;
  confidenceCalibrationAvailable: false;
};
export type RiskContext = {
  level: Analysis["risk"];
  tradingEnabled: boolean | null;
  emergencyStop: boolean | null;
  maxStake: number | null;
  dailyLossLimit: number | null;
  maxOpenContracts: number | null;
  sessionLimits: "ENFORCED_BY_DERIV_DEMO_RISK_ENGINE";
};

export function createCentralDecision(input: {
  analysis: Analysis;
  market: string;
  timeframeSeconds: number;
  evaluatedAt: string;
  expiresAt: string;
  apiVerification: VerificationStatus;
  visualVerification: VerificationStatus;
  verificationReasons?: string[];
  performance: PerformanceContext;
  risk: RiskContext;
  contract?: { stake: number; currency: string; durationValue: number; durationUnit: "s" | "m"; accountMode: "DEMO" | "LIVE" };
}) {
  const verificationBlocksDirection = input.apiVerification !== "VERIFIED"
    || input.visualVerification === "DISAGREEMENT"
    || input.visualVerification === "UNKNOWN";
  const direction: Direction = verificationBlocksDirection ? "WAIT" : input.analysis.direction;
  const reasons = [...input.analysis.rejectionReasons, ...(input.verificationReasons ?? [])];
  if (input.apiVerification !== "VERIFIED" && !reasons.length) reasons.push("Verified Deriv API data is unavailable.");
  if (input.visualVerification === "UNKNOWN") reasons.push("Shared-screen observations are incomplete or uncertain.");
  if (input.visualVerification === "DISAGREEMENT") reasons.push("Shared-screen observations conflict with verified market context.");
  const executionEligible = direction !== "WAIT"
    && input.analysis.risk !== "high" && input.analysis.risk !== "unassessed"
    && input.risk.tradingEnabled === true && input.risk.emergencyStop === false
    && (!input.contract || input.contract.accountMode === "DEMO");
  return {
    market: input.market,
    timeframeSeconds: input.timeframeSeconds,
    direction,
    confidence: null,
    confidenceKind: "uncalibrated" as const,
    supportingEvidence: input.analysis.evidence,
    rejectionReasons: [...new Set(reasons)],
    riskAssessment: { level: input.analysis.risk, executionEligible, controls: input.risk },
    visualVerification: input.visualVerification,
    apiVerification: input.apiVerification,
    priorPerformance: input.performance,
    evaluatedAt: input.evaluatedAt,
    expiresAt: input.expiresAt,
    contractParameters: direction === "WAIT" || !input.contract ? null : {
      contractType: direction === "RISE" ? "CALL" : "PUT",
      ...input.contract,
    },
    explanation: direction === "WAIT" && !verificationBlocksDirection
      ? input.analysis.explanation
      : direction === "WAIT"
        ? `WAIT. ${[...new Set(reasons)].join(" ")}`
        : input.analysis.explanation,
  };
}
