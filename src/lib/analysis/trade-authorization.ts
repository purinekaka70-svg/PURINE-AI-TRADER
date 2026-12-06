import type { Direction } from "@/lib/analysis/engine";

export function authorizeTradeDirection(input: {
  decision: Direction; requested: Direction; entryStatus: string | null | undefined;
  fresh: boolean; dataVerified: boolean; risk: string;
}) {
  return input.decision !== "WAIT" && input.requested === input.decision
    && input.entryStatus === "CONFIRMED" && input.fresh && input.dataVerified
    && input.risk !== "high" && input.risk !== "unassessed";
}
