import type { Direction } from "./engine.ts";

export type RiseFallContractType = "CALL" | "PUT";

/** Deriv Rise/Fall API mapping: PUT wins on a rise; CALL wins on a fall. */
export function derivContractTypeForDirection(direction: Exclude<Direction, "WAIT">): RiseFallContractType {
  return direction === "RISE" ? "PUT" : "CALL";
}
