export const SYSTEM_STATUS_VALUES = [
  "COLLECTING_MARKET_DATA", "ANALYZING", "WAITING_FOR_OPPORTUNITY", "OPPORTUNITY_DETECTED",
  "RISK_VALIDATION", "AWAITING_CONFIRMATION", "EXECUTING", "MONITORING_CONTRACT",
  "RECORDING_SETTLEMENT", "PAUSED", "ERROR",
] as const;

export type SystemStatusCode = typeof SYSTEM_STATUS_VALUES[number];
export type CentralSystemStatus = { state: SystemStatusCode; updatedAt: string; market?: string; detail?: string };

export function centralSystemStatus(state: SystemStatusCode, fields: Omit<CentralSystemStatus, "state" | "updatedAt"> = {}): CentralSystemStatus {
  return { state, updatedAt: new Date().toISOString(), ...fields };
}
