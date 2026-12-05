import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { DERIV_TOKEN_COOKIE, openDerivToken } from "@/lib/deriv/token-cookie";
import { parseVerifiedDerivAccounts } from "@/lib/deriv/accounts";
import { closeDerivSocket, openDerivDemoSocket, requestDerivMessage } from "@/lib/deriv/demo-ws";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const supabase = await createClient();
  const { data: claimsData } = await supabase.auth.getClaims();
  const claims = claimsData?.claims;
  if (!claims?.sub) return NextResponse.json({ connected: false, error: "Sign in required." }, { status: 401, headers: { "Cache-Control": "private, no-store" } });
  const cookieStore = await cookies();
  const encoded = cookieStore.get(DERIV_TOKEN_COOKIE)?.value;
  const auth = encoded ? openDerivToken(encoded) : null;
  if (!auth || auth.subject !== claims.sub) {
    const result = NextResponse.json({ connected: false }, { headers: { "Cache-Control": "private, no-store" } });
    if (encoded) result.cookies.delete(DERIV_TOKEN_COOKIE);
    return result;
  }
  try {
    const response = await fetch("https://api.derivws.com/trading/v1/options/accounts", { headers: { authorization: `Bearer ${auth.token}`, accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(12000) });
    if (response.status === 401) {
      const result = NextResponse.json({ connected: false, expired: true }, { headers: { "Cache-Control": "private, no-store" } });
      result.cookies.delete(DERIV_TOKEN_COOKIE);
      return result;
    }
    if (!response.ok) return NextResponse.json({ connected: false, error: response.status === 403 ? "Account details are unavailable. Confirm the Deriv app has the required account access." : "Deriv account information is temporarily unavailable." }, { status: 502, headers: { "Cache-Control": "private, no-store" } });
    const accounts = parseVerifiedDerivAccounts(await response.json());
    const requestedAccountId = new URL(request.url).searchParams.get("accountId");
    const demo = requestedAccountId
      ? accounts.find(account => account.account_id === requestedAccountId && (account.account_type?.toLowerCase() === "demo" || account.type?.toLowerCase() === "demo" || account.is_virtual === true))
      : accounts.find(account => account.account_type?.toLowerCase() === "demo" || account.type?.toLowerCase() === "demo" || account.is_virtual === true);
    if (requestedAccountId && !demo) return NextResponse.json({ connected: false, error: "Selected account is not verified as a Deriv Demo account." }, { status: 403, headers: { "Cache-Control": "private, no-store" } });
    if (!demo) return NextResponse.json({ connected: true, accounts }, { headers: { "Cache-Control": "private, no-store" } });
    let socket: WebSocket | null = null;
    try {
      socket = await openDerivDemoSocket(auth.token, demo.account_id);
      const balanceResponse = await requestDerivMessage(socket, { balance: 1 }, "balance");
      const balance = balanceResponse.balance as Record<string, unknown> | undefined;
      const withBalance = accounts.map(account => account.account_id === demo.account_id && balance && typeof balance.balance === "number" && Number.isFinite(balance.balance)
        ? { ...account, balance: balance.balance, currency: typeof balance.currency === "string" ? balance.currency : account.currency }
        : account);
      return NextResponse.json({ connected: true, accounts: withBalance }, { headers: { "Cache-Control": "private, no-store" } });
    } catch {
      return NextResponse.json({ connected: true, accounts, balanceUnavailable: true }, { headers: { "Cache-Control": "private, no-store" } });
    } finally { if (socket) closeDerivSocket(socket); }
  } catch {
    return NextResponse.json({ connected: false, error: "Could not reach Deriv account services." }, { status: 502, headers: { "Cache-Control": "private, no-store" } });
  }
}
