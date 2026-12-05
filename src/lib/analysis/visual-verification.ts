import type { Direction } from "@/lib/analysis/engine";
import type { VerificationStatus } from "@/lib/analysis/decision";

export type VisualMarketReading = {
  chartVisible: boolean;
  marketSymbol: string | null;
  timeframeSeconds: number | null;
  visiblePrice: number | null;
  visibleStake: number | null;
  visibleCurrency: string | null;
  accountMode: "DEMO" | "LIVE" | "UNKNOWN";
  chartTrend: "UP" | "DOWN" | "SIDEWAYS" | "UNCLEAR";
  candlePattern: string | null;
  confidence: number;
};

export function verifyVisualMarket(input: {
  visual: VisualMarketReading;
  expectedSymbol: string;
  expectedTimeframe: number;
  expectedStake: number;
  expectedCurrency: string;
  expectedAccountMode: "DEMO";
  apiFresh: boolean;
  apiPrice: number | null;
  apiDirection: Direction;
}) {
  const unknown: string[] = [];
  const disagreements: string[] = [];
  const { visual } = input;
  if (!visual.chartVisible || visual.confidence < 0.75) unknown.push("The shared chart could not be identified with sufficient confidence.");
  else {
    if (visual.marketSymbol === null) unknown.push("The visible market symbol could not be read.");
    else if (visual.marketSymbol.toUpperCase() !== input.expectedSymbol.toUpperCase()) disagreements.push(`Visible market ${visual.marketSymbol} differs from the selected market ${input.expectedSymbol}.`);
    if (visual.timeframeSeconds === null) unknown.push("The visible timeframe could not be read.");
    else if (visual.timeframeSeconds !== input.expectedTimeframe) disagreements.push("The visible timeframe differs from the selected chart timeframe.");
    if (visual.accountMode === "UNKNOWN") unknown.push("The visible account type could not be identified.");
    else if (visual.accountMode !== input.expectedAccountMode) disagreements.push(`Visible account type ${visual.accountMode} differs from the selected Demo account.`);
    if (visual.visibleStake === null) unknown.push("The visible stake could not be read.");
    else if (Math.abs(visual.visibleStake - input.expectedStake) > 0.01) disagreements.push("The visible stake differs from the selected stake.");
    if (visual.visibleCurrency === null) unknown.push("The visible stake currency could not be read.");
    else if (visual.visibleCurrency.toUpperCase() !== input.expectedCurrency.toUpperCase()) disagreements.push("The visible stake currency differs from the verified Demo account currency.");
    if (visual.visiblePrice === null) unknown.push("The current visible price could not be read.");
    if (visual.chartTrend === "UNCLEAR") unknown.push("The visible chart direction is unclear.");
    if (visual.candlePattern === null) unknown.push("The visible candlestick pattern could not be identified.");
  }

  const apiReasons: string[] = [];
  let apiVerification: VerificationStatus = "VERIFIED";
  if (!input.apiFresh || input.apiPrice === null) {
    apiVerification = "UNKNOWN";
    apiReasons.push("Current Deriv API market data is unavailable or stale.");
  } else if (visual.chartVisible && visual.confidence >= 0.75 && visual.visiblePrice !== null && Math.abs(visual.visiblePrice / input.apiPrice - 1) > 0.002) {
    apiVerification = "DISAGREEMENT";
    disagreements.push("The visible price differs from the verified Deriv quote by more than 0.2%.");
    apiReasons.push("The visible and API prices disagree.");
  }

  if (visual.chartVisible && visual.confidence >= 0.75) {
    if (visual.chartTrend === "UP" && input.apiDirection === "FALL" || visual.chartTrend === "DOWN" && input.apiDirection === "RISE") {
      disagreements.push("Visible trend direction conflicts with verified market analysis.");
      apiVerification = "DISAGREEMENT";
      apiReasons.push("Visual trend conflicts with the API-derived decision.");
    }
    const pattern = visual.candlePattern?.toLowerCase() ?? "";
    if (input.apiDirection === "RISE" && pattern.includes("bearish") || input.apiDirection === "FALL" && pattern.includes("bullish")) {
      disagreements.push("Visible candle pattern conflicts with verified market analysis.");
      apiVerification = "DISAGREEMENT";
      apiReasons.push("Visual candle pattern conflicts with the API-derived decision.");
    }
  }
  const visualVerification: VerificationStatus = disagreements.length ? "DISAGREEMENT" : unknown.length ? "UNKNOWN" : "VERIFIED";
  if (!input.apiFresh) unknown.push("Live Deriv API ticks or candles are missing or stale.");
  return {
    visualVerification,
    apiVerification,
    overallVerification: disagreements.length ? "DISAGREEMENT" as const : unknown.length ? "UNKNOWN" as const : "VERIFIED" as const,
    reasons: [...new Set([...disagreements, ...unknown, ...apiReasons])],
  };
}
