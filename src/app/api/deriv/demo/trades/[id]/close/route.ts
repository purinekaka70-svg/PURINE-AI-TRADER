import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { DERIV_TOKEN_COOKIE, openDerivToken } from "@/lib/deriv/token-cookie";
import { parseVerifiedDerivAccounts } from "@/lib/deriv/accounts";
import { closeDerivSocket, openDerivDemoSocket, requestDerivMessage } from "@/lib/deriv/demo-ws";
import { isDerivFlag } from "@/lib/deriv/flags";
import { DerivRequestError } from "@/lib/deriv/demo-ws";
import { centralSystemStatus } from "@/lib/analysis/system-status";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };
type Row = Record<string, unknown>;
function row(value: unknown): Row | null { return value && typeof value === "object" ? value as Row : null; }

export async function POST(request: Request, context: Context) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  const supabase = await createClient();
  const { data: claims, error: authError } = await supabase.auth.getClaims();
  const userId = claims?.claims?.sub;
  if (authError || !userId) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const { id } = await context.params;
  const { data: trade, error } = await supabase.from("deriv_demo_contracts").select("id,account_id,market_symbol,contract_id,status,currency").eq("id", id).eq("user_id", userId).maybeSingle();
  if (error || !trade) return NextResponse.json({ error: "Demo contract not found." }, { status: 404 });
  if (trade.status !== "open" || !trade.contract_id) return NextResponse.json({ error: "Only a broker-confirmed open contract can be closed." }, { status: 409 });

  const cookieStore = await cookies();
  const encoded = cookieStore.get(DERIV_TOKEN_COOKIE)?.value;
  const auth = encoded ? openDerivToken(encoded) : null;
  if (!auth || auth.subject !== userId) return NextResponse.json({ error: "Reconnect Deriv before closing this contract." }, { status: 401 });
  const accountsResponse = await fetch("https://api.derivws.com/trading/v1/options/accounts", { headers: { authorization: `Bearer ${auth.token}`, accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(12000) });
  if (!accountsResponse.ok) return NextResponse.json({ error: "The Demo account could not be re-verified. No close request was sent." }, { status: 502 });
  const account = parseVerifiedDerivAccounts(await accountsResponse.json()).find(item => item.account_id === trade.account_id);
  if (!account || !(account.account_type?.toLowerCase() === "demo" || account.type?.toLowerCase() === "demo" || account.is_virtual === true) || account.currency !== trade.currency) {
    return NextResponse.json({ error: "The saved contract account is no longer verified as the same Demo account and currency." }, { status: 403 });
  }

  let socket: WebSocket | null = null;
  try {
    socket = await openDerivDemoSocket(auth.token, trade.account_id);
    const contractId = Number(trade.contract_id);
    const beforeResponse = await requestDerivMessage(socket, { proposal_open_contract: 1, contract_id: contractId }, "proposal_open_contract");
    const before = row(beforeResponse.proposal_open_contract);
    if (!before || Number(before.contract_id) !== contractId) return NextResponse.json({ error: "Deriv did not verify the stored contract ID." }, { status: 502 });
    if (isDerivFlag(before.is_sold) || isDerivFlag(before.is_expired)) return NextResponse.json({ status: "settled", contractId, message: "Deriv already closed or settled this contract. Refresh its broker result." }, { status: 409 });
    if (!isDerivFlag(before.is_valid_to_sell)) return NextResponse.json({ error: "Deriv says this contract cannot be sold early right now." }, { status: 409 });

    const admin = createAdminClient();
    const { data: begun, error: beginError } = await admin.rpc("begin_deriv_demo_close", { p_trade_id: trade.id, p_user_id: userId });
    if (beginError || begun !== true) return NextResponse.json({ error: "A close request is already in progress. Refresh the broker status before trying again." }, { status: 409 });

    const sellResponse = await requestDerivMessage(socket, { sell: contractId, price: 0 }, "sell");
    const sale = row(sellResponse.sell);
    if (!sale || Number(sale.contract_id) !== contractId) return NextResponse.json({ error: "Deriv's close confirmation did not match this contract. Refresh its status before retrying." }, { status: 502 });
    const afterResponse = await requestDerivMessage(socket, { proposal_open_contract: 1, contract_id: contractId }, "proposal_open_contract");
    const after = row(afterResponse.proposal_open_contract);
    if (!after || Number(after.contract_id) !== contractId) return NextResponse.json({ error: "Deriv accepted a close request, but its final result is not available yet. Refresh contract status." }, { status: 202 });
    const profit = Number(after.profit);
    const isSold = isDerivFlag(after.is_sold);
    const isExpired = isDerivFlag(after.is_expired);
    const isClosed = isSold || isExpired;
    if (isClosed && Number.isFinite(profit)) {
      const exit = Number(after.sell_price ?? sale.sold_for);
      const response = { contract_id: contractId, status: after.status ?? "sold", is_sold: isSold, is_expired: isExpired, profit, sell_price: Number.isFinite(exit) ? exit : null, buy_price: Number(after.buy_price), currency: account.currency, close_request: "user_or_guarded_demo_close" };
      const { error: settleError } = await admin.rpc("settle_deriv_demo_contract", { p_trade_id: trade.id, p_status: isSold ? "sold" : profit > 0 ? "won" : profit < 0 ? "lost" : "breakeven", p_exit_price: Number.isFinite(exit) ? exit : null, p_profit_loss: profit, p_response: response });
      if (settleError) return NextResponse.json({ error: "Deriv closed the contract, but PURINE could not store the verified result. Refresh the trade before retrying." }, { status: 503 });
      return NextResponse.json({ status: "sold", contractId, profit, currency: account.currency, systemStatus: centralSystemStatus("RECORDING_SETTLEMENT", { market: trade.market_symbol, detail: `Deriv confirmed the closed result for contract ${contractId}.` }) }, { headers: { "Cache-Control": "private, no-store" } });
    }
    return NextResponse.json({ status: "closing", contractId, message: "Deriv accepted the close request. Refresh shortly for the final settlement." }, { status: 202, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof DerivRequestError) return NextResponse.json({ error: `Deriv rejected the close (${error.code}): ${error.providerMessage || "check the contract's sell window and account status."}` }, { status: 502 });
    return NextResponse.json({ error: "Deriv's close response is uncertain. Refresh the contract status before retrying." }, { status: 502 });
  } finally { if (socket) closeDerivSocket(socket); }
}
