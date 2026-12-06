import type { Analysis, Direction } from "@/lib/analysis/engine";
import type { ChartDrawing } from "@/lib/chart/drawings";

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
export type TimeframeConfirmation = { status: "ALIGNED" | "CONFLICT" | "INSUFFICIENT"; alignedTimeframes: number[]; conflictTimeframes: number[]; unavailableTimeframes: number[] };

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
  timeframeConfirmation?: TimeframeConfirmation;
  userAnnotations?: Pick<ChartDrawing, "id" | "tool" | "anchors">[];
}) {
  const verificationBlocksDirection = input.apiVerification !== "VERIFIED"
    || input.visualVerification === "DISAGREEMENT"
    || input.visualVerification === "UNKNOWN";
  const direction: Direction = verificationBlocksDirection ? "WAIT" : input.analysis.direction;
  const reasons = [...input.analysis.rejectionReasons, ...(input.verificationReasons ?? [])];
  if (input.timeframeConfirmation?.status === "CONFLICT") reasons.push("Higher-timeframe Deriv candles conflict with the current setup.");
  if (input.timeframeConfirmation?.status === "INSUFFICIENT") reasons.push("There is not enough verified higher-timeframe data to confirm this setup.");
  if (input.apiVerification !== "VERIFIED" && !reasons.length) reasons.push("Verified Deriv API data is unavailable.");
  if (input.visualVerification === "UNKNOWN") reasons.push("Shared-screen observations are incomplete or uncertain.");
  if (input.visualVerification === "DISAGREEMENT") reasons.push("Shared-screen observations conflict with verified market context.");
  const timeframeBlocksDirection = Boolean(input.timeframeConfirmation && input.timeframeConfirmation.status !== "ALIGNED");
  const finalDirection: Direction = verificationBlocksDirection || timeframeBlocksDirection ? "WAIT" : direction;
  const executionEligible = finalDirection !== "WAIT"
    && input.analysis.risk !== "high" && input.analysis.risk !== "unassessed"
    && input.risk.tradingEnabled === true && input.risk.emergencyStop === false
    && (!input.contract || input.contract.accountMode === "DEMO");
  return {
    market: input.market,
    timeframeSeconds: input.timeframeSeconds,
    direction: finalDirection,
    confidence: null,
    confidenceKind: "uncalibrated" as const,
    supportingEvidence: [
      ...input.analysis.evidence,
      ...(input.userAnnotations ?? []).map(annotation => `User annotation ${annotation.tool.replaceAll("_", " ")} (${annotation.anchors.map(anchor => anchor.price).join(" / ")}) is contextual and unverified; it is not API-confirmed support or resistance.`),
    ],
    userAnnotations: (input.userAnnotations ?? []).map(annotation => ({ ...annotation, verification: "USER_PROVIDED_UNVERIFIED" as const })),
    rejectionReasons: [...new Set(reasons)],
    riskAssessment: { level: input.analysis.risk, executionEligible, controls: input.risk },
    visualVerification: input.visualVerification,
    timeframeConfirmation: input.timeframeConfirmation ?? null,
    apiVerification: input.apiVerification,
    priorPerformance: input.performance,
    evaluatedAt: input.evaluatedAt,
    expiresAt: input.expiresAt,
    contractParameters: finalDirection === "WAIT" || !input.contract ? null : {
      contractType: finalDirection === "RISE" ? "CALL" : "PUT",
      ...input.contract,
    },
    explanation: finalDirection === "WAIT" && !verificationBlocksDirection && !timeframeBlocksDirection
      ? input.analysis.explanation
      : finalDirection === "WAIT"
        ? `WAIT. ${[...new Set(reasons)].join(" ")}`
        : input.analysis.explanation,
  };
}

export type CentralDecision = ReturnType<typeof createCentralDecision>;

/** A directional scan is tradable only after its matching entry trigger confirms. */
export function requireConfirmedEntry(decision: CentralDecision, setup: { status: string; reason: string } | null): CentralDecision {
  if (decision.direction === "WAIT") return decision;
  if (setup?.status === "CONFIRMED") return decision;
  const reason = setup?.reason ?? "No verified entry setup is available for this direction.";
  const message = `WAIT — NO TRADE. ${reason}`;
  return {
    ...decision,
    direction: "WAIT",
    confidence: null,
    contractParameters: null,
    riskAssessment: { ...decision.riskAssessment, executionEligible: false },
    rejectionReasons: [...new Set([...decision.rejectionReasons, reason])],
    explanation: message,
  };
}
