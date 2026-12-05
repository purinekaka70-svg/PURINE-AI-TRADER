export type VerifiedDerivAccount = {
  account_id: string;
  loginid?: string;
  account_type?: string;
  type?: string;
  currency?: string;
  account_name?: string;
  is_virtual?: boolean;
  balance?: number;
  status?: string;
};

function usableId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{2,64}$/.test(value);
}

/** Parse only identifiers and display fields from the trusted authenticated Deriv response. */
export function parseVerifiedDerivAccounts(payload: unknown): VerifiedDerivAccount[] {
  let raw: unknown = payload;
  if (raw && typeof raw === "object" && "data" in raw) raw = (raw as { data?: unknown }).data;
  if (raw && typeof raw === "object" && !Array.isArray(raw) && "accounts" in raw) raw = (raw as { accounts?: unknown }).accounts;
  if (!Array.isArray(raw) && raw && typeof raw === "object") raw = Object.values(raw as Record<string, unknown>).find(Array.isArray) ?? [];
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  return raw.flatMap((item): VerifiedDerivAccount[] => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    const accountId = usableId(row.account_id) ? row.account_id : usableId(row.loginid) ? row.loginid : null;
    if (!accountId || seen.has(accountId)) return [];
    seen.add(accountId);
    const safe: VerifiedDerivAccount = { account_id: accountId };
    for (const key of ["loginid", "account_type", "type", "currency", "account_name"] as const) if (typeof row[key] === "string" && row[key].length <= 100) safe[key] = row[key];
    if (typeof row.is_virtual === "boolean") safe.is_virtual = row.is_virtual;
    if (typeof row.balance === "number" && Number.isFinite(row.balance)) safe.balance = row.balance;
    if (typeof row.status === "string" && row.status.length <= 40) safe.status = row.status;
    return [safe];
  });
}

export function identityForAccount(account: VerifiedDerivAccount) {
  return account.account_id;
}
