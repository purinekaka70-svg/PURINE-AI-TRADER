import { NextResponse } from "next/server";
import { derivContractTypeForDirection } from "@/lib/analysis/deriv-contracts";
import { cookies } from "next/headers";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { DERIV_TOKEN_COOKIE, openDerivToken } from "@/lib/deriv/token-cookie";
import { parseVerifiedDerivAccounts } from "@/lib/deriv/accounts";
import { closeDerivSocket, DerivRequestError, openDerivDemoSocket, requestDerivMessage } from "@/lib/deriv/demo-ws";
import { centralSystemStatus } from "@/lib/analysis/system-status";
import { fetchAuthoritativeDerivDecision } from "@/lib/analysis/authoritative-market";
import { authorizeTradeDirection } from "@/lib/analysis/trade-authorization";
import { readSafeJson } from "@/lib/http/safe-json";
import { estimateEmpiricalDirectionalRates, evaluateFixedPayoutExpectedValue } from "@/lib/analysis/rise-fall-calibration";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const paramsSchema = z.object({ id: z.string().uuid() });
function object(value: unknown): Record<string, unknown> | null { return value && typeof value === "object" ? value as Record<string, unknown> : null; }

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  const body = await readSafeJson(request, 1024);
  if (!body.ok) return NextResponse.json({ error: body.reason === "too_large" ? "Purchase confirmation request is too large." : "Explicit manual purchase confirmation is required." }, { status: body.reason === "too_large" ? 413 : 400 });
  const confirmation = body.value;
  if (!confirmation || typeof confirmation !== "object" || (confirmation as { manualConfirmation?: unknown }).manualConfirmation !== true) return NextResponse.json({ error: "Explicit manual purchase confirmation is required." }, { status: 403 });
  const { id: rawId } = await context.params;
  const parsed = paramsSchema.safeParse({ id: rawId });
  if (!parsed.success) return NextResponse.json({ error: "Invalid Demo proposal." }, { status: 400 });
  const supabase = await createClient();
  const { data: claims, error: authError } = await supabase.auth.getClaims();
  const userId = claims?.claims?.sub;
  if (authError || !userId) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const { data: trade, error } = await supabase.from("deriv_demo_contracts")
    .select("id,signal_id,account_id,market_symbol,direction,contract_type,currency,duration_ticks,duration_value,duration_unit,stake,proposal_id,ask_price,offered_payout,status,proposal_expires_at,analysis_snapshot")
    .eq("id", parsed.data.id).eq("user_id", userId).maybeSingle();
  if (error || !trade) return NextResponse.json({ error: "Demo proposal not found." }, { status: 404 });
  const admin = createAdminClient();
  const rejectUnusedProposal = async (code: string) => {
    await admin.rpc("reject_deriv_demo_proposal", { p_trade_id: trade.id, p_user_id: userId, p_error_code: code, p_response: { purchase_sent: false } });
  };
  if (trade.status !== "proposal_ready" || !trade.proposal_id || !trade.proposal_expires_at || new Date(trade.proposal_expires_at).getTime() <= Date.now()) {
    return NextResponse.json({ error: "This proposal is expired or already submitted. Request a fresh quote; do not retry an uncertain purchase." }, { status: 409 });
  }
  const { data: signal } = await supabase.from("ai_signals").select("id,direction,evaluated_at,evaluated_epoch,timeframe_seconds,duration_minutes,strategy_version,data_verified,outcome").eq("id", trade.signal_id).eq("user_id", userId).maybeSingle();
  if (!signal) { await rejectUnusedProposal("signal_missing"); return NextResponse.json({ error: "The scan linked to this quote is no longer available. No purchase was sent; create a new quote." }, { status: 422 }); }
  if (!signal.data_verified || !["RISE", "FALL"].includes(signal.direction)) { await rejectUnusedProposal("signal_unverified"); return NextResponse.json({ error: "The scan linked to this quote is not verified as a RISE/FALL signal. No purchase was sent; create a new quote." }, { status: 422 }); }
  if (signal.direction !== trade.direction || trade.contract_type !== derivContractTypeForDirection(trade.direction) || trade.duration_unit !== "m" || Number(trade.duration_value) !== Number(signal.duration_minutes)) { await rejectUnusedProposal("proposal_context_mismatch"); return NextResponse.json({ error: "Proposal direction, contract type, or duration no longer matches the approved signal. No purchase was sent; request a fresh quote." }, { status: 422 }); }
  const { data: calibrationRows, error: calibrationError } = await admin.from("ai_signals").select("direction,outcome,evaluated_epoch")
    .eq("user_id", userId).eq("market_symbol", trade.market_symbol).eq("timeframe_seconds", Number(signal.timeframe_seconds))
    .eq("duration_minutes", Number(signal.duration_minutes)).eq("strategy_version", signal.strategy_version).eq("data_verified", true)
    .in("outcome", ["win", "loss"]).lt("evaluated_epoch", Number(signal.evaluated_epoch))
    .order("evaluated_epoch", { ascending: false }).limit(1000);
  if (calibrationError) { await rejectUnusedProposal("calibration_unavailable"); return NextResponse.json({ error: "Historical outcome calibration could not be re-verified. No purchase was sent; request a fresh quote." }, { status: 503 }); }
  const rates = estimateEmpiricalDirectionalRates((calibrationRows ?? []).map(row => ({ direction: row.direction as "RISE" | "FALL" | "WAIT", outcome: row.outcome as "win" | "loss" | "neutral" | null, evaluatedEpoch: Number(row.evaluated_epoch) })), Number(signal.duration_minutes), Number(signal.evaluated_epoch));
  const tradeDirection = trade.direction as "RISE" | "FALL";
  const rate = rates[tradeDirection];
  const ev = rate.calibrated ? evaluateFixedPayoutExpectedValue({ probabilityLowerBound: rate.lowerBound95!, stake: Number(trade.ask_price), payout: Number(trade.offered_payout) }) : null;
  const analysisSnapshot = trade.analysis_snapshot && typeof trade.analysis_snapshot === "object" ? trade.analysis_snapshot as Record<string, unknown> : {};
  const manualDemo = analysisSnapshot.execution_mode === "MANUAL";
  if ((rate.calibrated && !ev?.positive) || (!rate.calibrated && !manualDemo)) { await rejectUnusedProposal("payout_value_or_calibration_block"); return NextResponse.json({ error: rate.calibrated ? "The current proposal has negative conservative expected value at Deriv's payout. No purchase was sent; wait for a new signal." : "Historical outcomes are uncalibrated. Only a manually confirmed Demo entry can proceed; automatic purchase was not sent." }, { status: 422 }); }
  let authoritative;
  try { authoritative = await fetchAuthoritativeDerivDecision(trade.market_symbol, Number(signal.timeframe_seconds ?? 60), Number(signal.duration_minutes ?? 1)); }
  catch { await rejectUnusedProposal("fresh_analysis_unavailable"); return NextResponse.json({ error: "Fresh authoritative Deriv analysis is unavailable. No purchase was sent; scan again before placing another order." }, { status: 502 }); }
  const currentSetup = authoritative.decision.direction === "RISE" || authoritative.decision.direction === "FALL" ? authoritative.marketScan?.setups[authoritative.decision.direction] : null;
  if (!authorizeTradeDirection({ decision: authoritative.decision.direction, requested: trade.direction, entryStatus: currentSetup?.status, fresh: Date.now() < new Date(authoritative.decision.expiresAt).getTime(), dataVerified: authoritative.decision.apiVerification === "VERIFIED" && signal.direction === trade.direction, risk: authoritative.analysis.risk })) { await rejectUnusedProposal("market_signal_changed"); return NextResponse.json({
    error: `Market conditions changed during the order check. Latest direction: ${authoritative.decision.direction}; entry: ${currentSetup?.status ?? "not confirmed"}. No order was sent; the scan is updating.`,
    marketMoved: true,
    currentDirection: authoritative.decision.direction,
    currentEntryStatus: currentSetup?.status ?? null,
    currentPrice: authoritative.currentPrice,
    evaluatedAt: authoritative.decision.evaluatedAt,
  }, { status: 409, headers: { "Cache-Control": "private, no-store" } }); }
  const cookieStore = await cookies();
  const encoded = cookieStore.get(DERIV_TOKEN_COOKIE)?.value;
  const auth = encoded ? openDerivToken(encoded) : null;
  if (!auth || auth.subject !== userId) { await rejectUnusedProposal("deriv_reconnect_required"); return NextResponse.json({ error: "Reconnect your Deriv account before placing another Demo order. The old quote was cancelled." }, { status: 401 }); }
  const accountsResponse = await fetch("https://api.derivws.com/trading/v1/options/accounts", { headers: { authorization: `Bearer ${auth.token}`, accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(12000) });
  if (!accountsResponse.ok) { await rejectUnusedProposal("demo_account_verification_failed"); return NextResponse.json({ error: "Deriv account could not be re-verified. No purchase was sent; reconnect and request a fresh quote." }, { status: 502 }); }
  const account = parseVerifiedDerivAccounts(await accountsResponse.json()).find(item => item.account_id === trade.account_id);
  if (!account || !(account.account_type?.toLowerCase() === "demo" || account.type?.toLowerCase() === "demo" || account.is_virtual === true) || account.currency !== trade.currency) {
    await rejectUnusedProposal("demo_account_mismatch");
    return NextResponse.json({ error: "The selected account is not currently verified as the same Demo account and currency. No purchase was sent; select the connected Demo account and request a fresh quote." }, { status: 403 });
  }

  const { data: begun, error: beginError } = await admin.rpc("begin_deriv_demo_purchase_guarded", { p_trade_id: trade.id, p_user_id: userId });
  if (beginError || begun !== true) { await rejectUnusedProposal("demo_purchase_preflight_blocked"); return NextResponse.json({ error: "Demo risk settings blocked this order, the quote expired, or it was already submitted. No purchase was sent; review risk settings and request a fresh quote." }, { status: 409 }); }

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
    return NextResponse.json({ tradeId: trade.id, contractId, status: "open", mode: "DEMO", stake: buyPrice, payout: Number.isFinite(payout) ? payout : Number(trade.offered_payout), currency: trade.currency, calibration: { calibrated: rate.calibrated, samples: rate.samples }, systemStatus: centralSystemStatus("MONITORING_CONTRACT", { market: trade.market_symbol, detail: rate.calibrated ? `Deriv confirmed contract ${contractId}; calibrated payout checks passed and monitoring is active.` : `Deriv confirmed Demo contract ${contractId}; historical probability is uncalibrated and monitoring is active.` }) }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    const rejection = err instanceof DerivRequestError && err.requestType === "buy" ? err : null;
    const definiteRejection = Boolean(rejection) || err instanceof Error && /^buy:[A-Za-z0-9_]+$/.test(err.message);
    const rejectionCode = (rejection?.code ?? (err instanceof Error ? err.message.slice(4) : "DerivError")).replace(/[^A-Za-z0-9_]/g, "").slice(0, 64) || "DerivError";
    const rejectionMessage = rejection?.providerMessage.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, 240);
    await admin.rpc("mark_deriv_demo_purchase_state", { p_trade_id: trade.id, p_status: definiteRejection ? "rejected" : "purchase_unknown", p_error_code: definiteRejection ? `deriv_${rejectionCode}` : "buy_response_uncertain", p_response: definiteRejection ? { rejected: true, code: rejectionCode, message: rejectionMessage || null } : {} });
    return NextResponse.json({ error: definiteRejection ? `Deriv rejected the Demo purchase (${rejectionCode})${rejectionMessage ? `: ${rejectionMessage}` : "."}` : "Deriv purchase response is uncertain. Retry is blocked; reconcile the Demo statement first.", retryBlocked: !definiteRejection }, { status: definiteRejection ? 422 : 503 });
  } finally { if (socket) closeDerivSocket(socket); }
}
