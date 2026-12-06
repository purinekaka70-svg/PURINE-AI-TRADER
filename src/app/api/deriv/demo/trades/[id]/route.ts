import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { DERIV_TOKEN_COOKIE, openDerivToken } from "@/lib/deriv/token-cookie";
import { parseVerifiedDerivAccounts } from "@/lib/deriv/accounts";
import { closeDerivSocket, openDerivDemoSocket, requestDerivMessage } from "@/lib/deriv/demo-ws";
import { isDerivFlag } from "@/lib/deriv/flags";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };
function record(value: unknown): Record<string, unknown> | null { return value && typeof value === "object" ? value as Record<string, unknown> : null; }

async function handle(_request: Request, context: Context, allowReconcile: boolean) {
  const supabase = await createClient();
  const { data: claims, error: authError } = await supabase.auth.getClaims();
  const userId = claims?.claims?.sub;
  if (authError || !userId) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const { id } = await context.params;
  const { data: trade, error } = await supabase.from("deriv_demo_contracts").select("id,account_id,contract_id,status,market_symbol,contract_type,currency,stake,proposal_id,ask_price,offered_payout,purchase_attempted_at").eq("id", id).eq("user_id", userId).maybeSingle();
  if (error || !trade) return NextResponse.json({ error: "Demo contract not found." }, { status: 404 });
  const reconcile = allowReconcile && new URL(_request.url).searchParams.get("reconcile") === "1";
  if (trade.status !== "open" && !(trade.status === "purchase_unknown" && reconcile)) return NextResponse.json({ trade, monitored: false }, { headers: { "Cache-Control": "private, no-store" } });
  const cookieStore = await cookies();
  const encoded = cookieStore.get(DERIV_TOKEN_COOKIE)?.value;
  const auth = encoded ? openDerivToken(encoded) : null;
  if (!auth || auth.subject !== userId) return NextResponse.json({ error: "Reconnect Deriv to monitor this Demo contract." }, { status: 401 });
  const accountsResponse = await fetch("https://api.derivws.com/trading/v1/options/accounts", { headers: { authorization: `Bearer ${auth.token}`, accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(12000) });
  if (!accountsResponse.ok) return NextResponse.json({ error: "Demo account could not be re-verified." }, { status: 502 });
  const account = parseVerifiedDerivAccounts(await accountsResponse.json()).find(row => row.account_id === trade.account_id);
  if (!account || !(account.account_type?.toLowerCase() === "demo" || account.type?.toLowerCase() === "demo" || account.is_virtual === true)) return NextResponse.json({ error: "The selected account is no longer verified as Demo." }, { status: 403 });
  let socket: WebSocket | null = null;
  try {
    socket = await openDerivDemoSocket(auth.token, trade.account_id);
    if (trade.status === "purchase_unknown" && reconcile) {
      const attemptedAt = Math.floor(new Date(trade.purchase_attempted_at).getTime() / 1000);
      const statementResponse = await requestDerivMessage(socket, { statement: 1, action_type: "buy", date_from: Math.max(0, attemptedAt - 10), description: 1, limit: 20 }, "statement");
      const statement = record(statementResponse.statement);
      const transactions = Array.isArray(statement?.transactions) ? statement.transactions : [];
      const appId = process.env.DERIV_CLIENT_ID;
      const matching = transactions.filter(item => {
        const tx = record(item);
        if (!tx) return false;
        const amount = Math.abs(Number(tx.amount));
        const shortcode = String(tx.shortcode ?? "").toUpperCase();
        const time = Number(tx.transaction_time ?? tx.purchase_time);
        return String(tx.app_id ?? "") === String(appId ?? "") && Number.isFinite(amount) && Math.abs(amount - Number(trade.ask_price)) <= 0.02
          && shortcode.includes(trade.contract_type) && shortcode.includes(trade.market_symbol.toUpperCase())
          && Number.isFinite(time) && time >= attemptedAt - 10 && time <= Math.floor(Date.now() / 1000) + 5;
      });
      if (matching.length !== 1) return NextResponse.json({ trade, reconciled: false, reason: matching.length ? "ambiguous_statement_match" : "no_confirmed_buy_found", retryBlocked: true }, { headers: { "Cache-Control": "private, no-store" } });
      const transaction = record(matching[0])!;
      const contractId = Number(transaction.contract_id);
      if (!Number.isSafeInteger(contractId) || contractId <= 0) return NextResponse.json({ trade, reconciled: false, reason: "statement_missing_contract_id", retryBlocked: true }, { headers: { "Cache-Control": "private, no-store" } });
      const contractResponse = await requestDerivMessage(socket, { proposal_open_contract: 1, contract_id: contractId }, "proposal_open_contract");
      const contract = record(contractResponse.proposal_open_contract);
      if (!contract || Number(contract.contract_id) !== contractId) return NextResponse.json({ trade, reconciled: false, reason: "contract_confirmation_unavailable", retryBlocked: true }, { headers: { "Cache-Control": "private, no-store" } });
      const buyPrice = Number(contract.buy_price ?? Math.abs(Number(transaction.amount)));
      const payout = Number(contract.payout ?? trade.offered_payout);
      const safeStatement = { transaction_id: transaction.transaction_id ?? null, contract_id: contractId, shortcode: transaction.shortcode ?? null, app_id: transaction.app_id ?? null, amount: transaction.amount ?? null, transaction_time: transaction.transaction_time ?? null, reconciled_from_statement: true };
      const { data: saved, error: saveError } = await createAdminClient().rpc("finish_deriv_demo_purchase", { p_trade_id: trade.id, p_contract_id: contractId, p_buy_price: buyPrice, p_payout: Number.isFinite(payout) ? payout : Number(trade.offered_payout), p_buy_response: safeStatement });
      if (saveError || saved !== true) return NextResponse.json({ error: "The Deriv purchase was found, but PURINE could not save the reconciliation. Do not retry." }, { status: 503 });
      return NextResponse.json({ tradeId: trade.id, mode: "DEMO", reconciled: true, contractId, status: "open" }, { headers: { "Cache-Control": "private, no-store" } });
    }
    if (trade.status !== "open" || trade.contract_id == null) return NextResponse.json({ trade, monitored: false }, { headers: { "Cache-Control": "private, no-store" } });
    const [contractResponse, balanceResponse] = await Promise.all([
      requestDerivMessage(socket, { proposal_open_contract: 1, contract_id: Number(trade.contract_id) }, "proposal_open_contract"),
      requestDerivMessage(socket, { balance: 1 }, "balance"),
    ]);
    const contract = record(contractResponse.proposal_open_contract);
    if (!contract || Number(contract.contract_id) !== Number(trade.contract_id)) return NextResponse.json({ error: "Deriv's contract update did not match the stored contract." }, { status: 502 });
    const isSold = isDerivFlag(contract.is_sold);
    const isExpired = isDerivFlag(contract.is_expired);
    const isComplete = isSold || isExpired;
    const profit = Number(contract.profit);
    if (isComplete && Number.isFinite(profit)) {
      const status = isSold ? "sold" : profit > 0 ? "won" : profit < 0 ? "lost" : "breakeven";
      const rawExit = contract.sell_price ?? contract.exit_tick ?? contract.current_spot;
      const exitPrice = Number(rawExit);
      const safeContract = { contract_id: Number(contract.contract_id), status: contract.status, is_sold: isSold, is_expired: isExpired, profit, sell_price: Number.isFinite(exitPrice) ? exitPrice : null, buy_price: Number(contract.buy_price), currency: typeof contract.currency === "string" ? contract.currency : account.currency ?? null, date_expiry: Number(contract.date_expiry) };
      const { error: settleError } = await createAdminClient().rpc("settle_deriv_demo_contract", { p_trade_id: trade.id, p_status: status, p_exit_price: Number.isFinite(exitPrice) ? exitPrice : null, p_profit_loss: profit, p_response: safeContract });
      if (settleError) return NextResponse.json({ error: "Deriv settlement was received but could not be stored." }, { status: 503 });
    }
    const balance = record(balanceResponse.balance);
    return NextResponse.json({ tradeId: trade.id, mode: "DEMO", monitored: true, contract: { status: contract.status, is_sold: isSold, is_expired: isExpired, is_valid_to_sell: isDerivFlag(contract.is_valid_to_sell), profit: Number.isFinite(profit) ? profit : null, current_spot: Number.isFinite(Number(contract.current_spot)) ? Number(contract.current_spot) : null, date_expiry: Number(contract.date_expiry) }, balance: balance && Number.isFinite(Number(balance.balance)) ? { amount: Number(balance.balance), currency: String(balance.currency ?? "") } : null }, { headers: { "Cache-Control": "private, no-store" } });
  } catch { return NextResponse.json({ error: "Deriv Demo contract status is temporarily unavailable. The contract was not resubmitted." }, { status: 502 }); }
  finally { if (socket) closeDerivSocket(socket); }
}

export async function GET(request: Request, context: Context) { return handle(request, context, false); }

export async function POST(request: Request, context: Context) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  return handle(request, context, true);
}
