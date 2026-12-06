/** Deriv's current API serializes contract flags as 0/1, while older responses
 * and some fixtures use booleans. Accept both representations consistently. */
export function isDerivFlag(value: unknown): boolean {
  return value === true || value === 1 || value === "1";
}
