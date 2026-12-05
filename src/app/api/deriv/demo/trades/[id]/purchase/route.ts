import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { DERIV_TOKEN_COOKIE, openDerivToken } from "@/lib/deriv/token-cookie";
import { parseVerifiedDerivAccounts } from "@/lib/deriv/accounts";
import { closeDerivSocket, openDerivDemoSocket, requestDerivMessage } from "@/lib/deriv/demo-ws";
import { centralSystemStatus } from "@/lib/analysis/system-status";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const paramsSchema = z.object({ id: z.string().uuid() });
function object(value: unknown): Record<string, unknown> | null { return value && typeof value === "object" ? value as Record<string, unknown> : null; }

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  const { id: rawId } = await context.params;
  const parsed = paramsSchema.safeParse({ id: rawId });
  if (!parsed.success) return NextResponse.json({ error: "Invalid Demo proposal." }, { status: 400 });
  const supabase = await createClient();
  const { data: claims, error: authError } = await supabase.auth.getClaims();
  const userId = claims?.claims?.sub;
  if (authError || !userId) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const { data: trade, error } = await supabase.from("deriv_demo_contracts")
    .select("id,account_id,market_symbol,contract_type,currency,duration_ticks,stake,proposal_id,ask_price,offered_payout,status,proposal_expires_at")
    .eq("id", parsed.data.id).eq("user_id", userId).maybeSingle();
  if (error || !trade) return NextResponse.json({ error: "Demo proposal not found." }, { status: 404 });
  if (trade.status !== "proposal_ready" || !trade.proposal_id || !trade.proposal_expires_at || new Date(trade.proposal_expires_at).getTime() <= Date.now()) {
    return NextResponse.json({ error: "This proposal is expired or already submitted. Request a fresh quote; do not retry an uncertain purchase." }, { status: 409 });
  }
  const cookieStore = await cookies();
  const encoded = cookieStore.get(DERIV_TOKEN_COOKIE)?.value;
  const auth = encoded ? openDerivToken(encoded) : null;
  if (!auth || auth.subject !== userId) return NextResponse.json({ error: "Reconnect your Deriv account before confirming this Demo purchase." }, { status: 401 });
  const accountsResponse = await fetch("https://api.derivws.com/trading/v1/options/accounts", { headers: { authorization: `Bearer ${auth.token}`, accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(12000) });
  if (!accountsResponse.ok) return NextResponse.json({ error: "Deriv account could not be re-verified. No purchase was sent." }, { status: 502 });
  const account = parseVerifiedDerivAccounts(await accountsResponse.json()).find(item => item.account_id === trade.account_id);
  if (!account || !(account.account_type?.toLowerCase() === "demo" || account.type?.toLowerCase() === "demo" || account.is_virtual === true) || account.currency !== trade.currency) {
    return NextResponse.json({ error: "The selected account is not currently verified as the same Demo account and currency. No purchase was sent." }, { status: 403 });
  }

  const admin = createAdminClient();
  const { data: begun, error: beginError } = await admin.rpc("begin_deriv_demo_purchase_guarded", { p_trade_id: trade.id, p_user_id: userId });
  if (beginError || begun !== true) return NextResponse.json({ error: "Demo risk settings are stopped, the proposal expired, or it was already submitted. No purchase was sent." }, { status: 409 });

  let socket: WebSocket | null = null;
  try {
    socket = await openDerivDemoSocket(auth.token, trade.account_id);
    const message = await requestDerivMessage(socket, { buy: trade.proposal_id, price: Number(trade.ask_price) }, "buy");
    const buy = object(message.buy);
    const contractId = Number(buy?.contract_id), buyPrice = Number(buy?.buy_price), payout = Number(buy?.payout);
    if (!Number.isSafeInteger(contractId) || contractId <= 0 || !Number.isFinite(buyPrice) || buyPrice <= 0) throw new Error("uncertain");
    const confirmation = { contract_id: contractId, buy_price: buyPrice, payout: Number.isFinite(payout) ? payout : null, purchase_time: Number(buy?.purchase_time) };
    const { data: saved, error: saveError } = await admin.rpc("finish_deriv_demo_purchase", { p_trade_id: trade.id, p_contract_id: contractId, p_buy_price: buyPrice, p_payout: Number.isFinite(payout) ? payout : Number(trade.offered_payout), p_buy_response: confirmation });
    if (saveError || saved !== true) {
      await admin.rpc("mark_deriv_demo_purchase_state", { p_trade_id: trade.id, p_status: "purchase_unknown", p_error_code: "database_confirmation_failed", p_response: confirmation });
      return NextResponse.json({ error: "Deriv confirmed this Demo contract, but PURINE could not save it. Do not retry; reconcile the Deriv statement.", retryBlocked: true }, { status: 503 });
    }
    return NextResponse.json({ tradeId: trade.id, contractId, status: "open", mode: "DEMO", stake: buyPrice, payout: Number.isFinite(payout) ? payout : Number(trade.offered_payout), currency: trade.currency, systemStatus: centralSystemStatus("MONITORING_CONTRACT", { market: trade.market_symbol, detail: `Deriv confirmed contract ${contractId}; contract monitoring is active.` }) }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    const definiteRejection = err instanceof Error && /^buy:[A-Za-z0-9_]+$/.test(err.message);
    await admin.rpc("mark_deriv_demo_purchase_state", { p_trade_id: trade.id, p_status: definiteRejection ? "rejected" : "purchase_unknown", p_error_code: definiteRejection ? `deriv_${err.message.slice(4)}` : "buy_response_uncertain", p_response: definiteRejection ? { rejected: true, code: err.message.slice(4) } : {} });
    return NextResponse.json({ error: definiteRejection ? "Deriv rejected the Demo purchase." : "Deriv purchase response is uncertain. Retry is blocked; reconcile the Demo statement first.", retryBlocked: !definiteRejection }, { status: definiteRejection ? 422 : 503 });
  } finally { if (socket) closeDerivSocket(socket); }
}
