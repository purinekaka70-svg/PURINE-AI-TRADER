import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { DERIV_TOKEN_COOKIE, openDerivToken } from "@/lib/deriv/token-cookie";
import { parseVerifiedDerivAccounts } from "@/lib/deriv/accounts";
import { fetchAuthoritativeDerivDecision } from "@/lib/analysis/authoritative-market";
import { authorizeTradeDirection } from "@/lib/analysis/trade-authorization";
import { closeDerivSocket, DerivRequestError, openDerivDemoSocket, openDerivPublicSocket, requestDerivMessage } from "@/lib/deriv/demo-ws";
import { centralSystemStatus } from "@/lib/analysis/system-status";
import { readSafeJson } from "@/lib/http/safe-json";
import { estimateEmpiricalDirectionalRates, evaluateFixedPayoutExpectedValue } from "@/lib/analysis/rise-fall-calibration";
import { derivContractTypeForDirection } from "@/lib/analysis/deriv-contracts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const requestSchema = z.object({ intent: z.literal("purchase"), signalId: z.string().uuid(), direction: z.enum(["RISE", "FALL"]), accountId: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/), stake: z.number().finite().min(0.35).max(100000), durationMinutes: z.number().int().refine(value => [1, 2, 5, 10, 15].includes(value)).default(1), executionMode: z.enum(["MANUAL", "AUTOMATION"]).default("MANUAL") });
const failures: Record<string, string> = {
  demo_trading_stopped: "Demo execution is disabled or stopped in risk settings.", demo_stake_exceeds_limit: "Order stake is above your current Demo maximum. Lower the stake or adjust Maximum stake under Settings → Demo risk limits.", account_not_verified_demo: "The selected account is not verified as a connected Demo account.", signal_not_found: "Signal not found.", signal_not_tradeable: "Only a fresh, low/moderate-risk RISE/FALL analysis can be executed.", signal_already_resolved: "This signal already has a measured outcome.", signal_stale: "Signal is stale. Wait for a new analysis.", signal_already_executed: "This scan was already processed; refresh for a new verified signal.", demo_max_open_reached: "Maximum open demo contracts reached.", demo_daily_trade_limit: "Maximum daily demo trades reached.", demo_daily_loss_limit: "Daily demo loss limit reached.", demo_consecutive_loss_limit: "Consecutive demo loss limit reached.", demo_loss_cooldown: "Demo trading cooldown after a loss is active.", demo_max_drawdown: "Maximum demo drawdown reached.", invalid_duration: "Contract duration is invalid.", contract_direction_mismatch: "Rise/Fall contract type did not match the analysis.", unfavorable_proposal: "Deriv's proposal does not offer a positive payout above stake.",
};
function userSafeError(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  const sqlCode = message.match(/[a-z_]+$/)?.[0] ?? "";
  return failures[sqlCode] ?? (message.startsWith("Deriv") ? message.split(":")[0] : "Demo purchase could not be completed. No live account was contacted.");
}
function object(value: unknown): Record<string, unknown> | null { return value && typeof value === "object" ? value as Record<string, unknown> : null; }

export async function GET() {
  const supabase = await createClient();
  const { data: claims, error: authError } = await supabase.auth.getClaims();
  const userId = claims?.claims?.sub;
  if (authError || !userId) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const [{ data, error }, { data: performance, error: performanceError }, { data: risk, error: riskError }] = await Promise.all([
    supabase.from("deriv_demo_contracts").select("id,signal_id,account_id,account_mode,market_symbol,direction,contract_type,currency,duration_ticks,duration_value,duration_unit,stake,proposal_id,proposal_expires_at,ask_price,offered_payout,potential_profit,contract_id,buy_price,exit_price,profit_loss,status,error_code,created_at,opened_at,closed_at").eq("user_id", userId).order("created_at", { ascending: false }).limit(100),
    supabase.rpc("get_deriv_demo_performance"),
    supabase.from("deriv_demo_risk_settings").select("trading_enabled,emergency_stop").eq("user_id", userId).maybeSingle(),
  ]);
  if (error) return NextResponse.json({ error: "Demo contract history is unavailable. Apply the demo contracts migration." }, { status: 503 });
  if (performanceError) return NextResponse.json({ error: "Demo performance totals are unavailable. Apply the latest Supabase migration." }, { status: 503 });
  const signalIds = [...new Set((data ?? []).map(trade => trade.signal_id).filter((id): id is string => typeof id === "string"))];
  const signalTimeframes = signalIds.length ? await supabase.from("ai_signals").select("id,timeframe_seconds").eq("user_id", userId).in("id", signalIds) : { data: [], error: null };
  if (signalTimeframes.error) return NextResponse.json({ error: "Contract entry timeframes could not be verified for reversal monitoring." }, { status: 503 });
  const timeframeBySignal = new Map((signalTimeframes.data ?? []).map(signal => [signal.id, Number(signal.timeframe_seconds)]));
  const enrichedTrades = (data ?? []).map(trade => ({ ...trade, signal_timeframe_seconds: timeframeBySignal.get(trade.signal_id) ?? null }));
  const openTrade = data?.find(trade => trade.status === "open");
  const proposal = data?.find(trade => trade.status === "proposal_ready" && trade.proposal_expires_at && new Date(trade.proposal_expires_at).getTime() > Date.now());
  const uncertain = data?.find(trade => trade.status === "purchase_unknown");
  const latest = data?.[0];
  const recentlySettled = latest?.closed_at && Date.now() - new Date(latest.closed_at).getTime() < 120_000
    && ["won", "lost", "sold", "breakeven"].includes(latest.status);
  const state = riskError || !risk ? "ERROR"
    : !risk.trading_enabled || risk.emergency_stop ? "PAUSED"
      : openTrade ? "MONITORING_CONTRACT"
        : proposal ? "AWAITING_CONFIRMATION"
          : uncertain ? "ERROR"
            : recentlySettled ? "RECORDING_SETTLEMENT" : "WAITING_FOR_OPPORTUNITY";
  const detail = state === "ERROR" ? "Risk or purchase state requires reconciliation."
    : state === "PAUSED" ? "Demo risk settings are disabled or emergency-stopped."
      : state === "MONITORING_CONTRACT" ? `Monitoring Deriv-confirmed contract ${openTrade?.contract_id ?? ""}.`.trim()
        : state === "AWAITING_CONFIRMATION" ? "A verified Deriv proposal is waiting for explicit purchase confirmation."
          : state === "RECORDING_SETTLEMENT" ? "The latest verified Deriv settlement is being recorded."
            : "No approved opportunity or open contract is active.";
  return NextResponse.json({ trades: enrichedTrades, performance: performance ?? [], systemStatus: centralSystemStatus(state, { market: openTrade?.market_symbol ?? proposal?.market_symbol ?? latest?.market_symbol, detail }) }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  const supabase = await createClient();
  const { data: claims, error: authError } = await supabase.auth.getClaims();
  const userId = claims?.claims?.sub;
  if (authError || !userId) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const body = await readSafeJson(request, 4 * 1024);
  if (!body.ok) return NextResponse.json({ error: body.reason === "too_large" ? "Demo order request is too large." : "Invalid JSON body." }, { status: body.reason === "too_large" ? 413 : 400 });
  const parsed = requestSchema.safeParse(body.value);
  if (!parsed.success) return NextResponse.json({ error: "Invalid Demo order request." }, { status: 400 });
  const requestedStake = Math.round(parsed.data.stake * 100) / 100;
  const cookieStore = await cookies();
  const encodedToken = cookieStore.get(DERIV_TOKEN_COOKIE)?.value;
  const auth = encodedToken ? openDerivToken(encodedToken) : null;
  if (!auth || auth.subject !== userId) return NextResponse.json({ error: "Reconnect your Deriv account before placing a Demo order." }, { status: 401 });

  const { data: signal, error: signalError } = await supabase.from("ai_signals").select("id,market_symbol,direction,evaluated_at,evaluated_epoch,entry_price,entry_observation_seq,risk_level,outcome,outcome_target_ticks,duration_minutes,timeframe_seconds,strategy_version,data_verified").eq("id", parsed.data.signalId).eq("user_id", userId).maybeSingle();
  if (signalError || !signal) return NextResponse.json({ error: "Signal not found." }, { status: 404 });
  if (Number(signal.duration_minutes) !== parsed.data.durationMinutes) return NextResponse.json({ error: "The selected contract duration does not match the freshly scanned forecast horizon. Scan again after choosing its duration." }, { status: 409 });
  const signalAgeMs = Date.now() - new Date(signal.evaluated_at).getTime();
  if (!signal.data_verified || signal.outcome || !["RISE", "FALL"].includes(signal.direction) || ["high", "unassessed"].includes(signal.risk_level) || signalAgeMs < -5000 || signalAgeMs > 45000) return NextResponse.json({ error: "Only a fresh, server-verified, unresolved, non-high-risk RISE/FALL signal can be executed." }, { status: 422 });
  if (signal.direction !== parsed.data.direction) return NextResponse.json({ error: "Requested direction does not match the authoritative signal." }, { status: 422 });
  const admin = createAdminClient();
  const { data: calibrationRows, error: calibrationError } = await admin.from("ai_signals")
    .select("direction,outcome,evaluated_epoch").eq("user_id", userId).eq("market_symbol", signal.market_symbol)
    .eq("timeframe_seconds", Number(signal.timeframe_seconds)).eq("duration_minutes", Number(signal.duration_minutes))
    .eq("strategy_version", signal.strategy_version).eq("data_verified", true).in("outcome", ["win", "loss"])
    .lt("evaluated_epoch", Number(signal.evaluated_epoch)).order("evaluated_epoch", { ascending: false }).limit(1000);
  if (calibrationError) return NextResponse.json({ error: "Historical outcome calibration is unavailable. No quote was requested." }, { status: 503 });
  const empiricalRates = estimateEmpiricalDirectionalRates((calibrationRows ?? []).map(row => ({ direction: row.direction as "RISE" | "FALL" | "WAIT", outcome: row.outcome as "win" | "loss" | "neutral" | null, evaluatedEpoch: Number(row.evaluated_epoch) })), Number(signal.duration_minutes), Number(signal.evaluated_epoch));
  const signalDirection = signal.direction as "RISE" | "FALL";
  const historicalRate = empiricalRates[signalDirection];
  let authoritative;
  try { authoritative = await fetchAuthoritativeDerivDecision(signal.market_symbol, Number(signal.timeframe_seconds ?? 60), Number(signal.duration_minutes ?? parsed.data.durationMinutes)); }
  catch { return NextResponse.json({ error: "Fresh authoritative Deriv analysis is unavailable. No quote was requested." }, { status: 502 }); }
  const currentSetup = authoritative.decision.direction === "RISE" || authoritative.decision.direction === "FALL" ? authoritative.marketScan?.setups[authoritative.decision.direction] : null;
  if (!authorizeTradeDirection({ decision: authoritative.decision.direction, requested: signal.direction, entryStatus: currentSetup?.status, fresh: signalAgeMs >= -5000 && signalAgeMs <= 45000 && Date.now() < new Date(authoritative.decision.expiresAt).getTime(), dataVerified: authoritative.decision.apiVerification === "VERIFIED", risk: authoritative.analysis.risk })) return NextResponse.json({
    error: `Market conditions changed during the order check. Latest direction: ${authoritative.decision.direction}; entry: ${currentSetup?.status ?? "not confirmed"}. No order was sent; the scan is updating.`,
    marketMoved: true,
    currentDirection: authoritative.decision.direction,
    currentEntryStatus: currentSetup?.status ?? null,
    currentPrice: authoritative.currentPrice,
    evaluatedAt: authoritative.decision.evaluatedAt,
  }, { status: 409, headers: { "Cache-Control": "private, no-store" } });

  const accountsResponse = await fetch("https://api.derivws.com/trading/v1/options/accounts", { headers: { authorization: `Bearer ${auth.token}`, accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(12000) });
  if (!accountsResponse.ok) return NextResponse.json({ error: "Deriv account verification failed. No order was sent." }, { status: 502 });
  const accounts = parseVerifiedDerivAccounts(await accountsResponse.json());
  const account = accounts.find(row => row.account_id === parsed.data.accountId);
  const isDemo = account?.account_type?.toLowerCase() === "demo" || account?.type?.toLowerCase() === "demo" || account?.is_virtual === true;
  if (!account || !isDemo) return NextResponse.json({ error: "Selected account is not verified as Demo. No order was sent." }, { status: 403 });
  if (!account.currency) return NextResponse.json({ error: "Deriv did not verify the Demo account currency." }, { status: 422 });

  const { data: riskSettings, error: riskSettingsError } = await supabase.from("deriv_demo_risk_settings")
    .select("max_stake").eq("user_id", userId).maybeSingle();
  if (riskSettingsError) return NextResponse.json({ error: "Could not verify your Demo stake limit. No order was sent." }, { status: 503 });
  const maxStake = Number(riskSettings?.max_stake ?? 2);
  if (!Number.isFinite(maxStake) || requestedStake > maxStake) return NextResponse.json({
    error: `Requested stake ${account.currency} ${requestedStake.toFixed(2)} exceeds your Demo maximum of ${account.currency} ${Number.isFinite(maxStake) ? maxStake.toFixed(2) : "unavailable"}. Raise Maximum stake in Settings → Demo risk limits, or enter a smaller stake. No order was sent.`,
    code: "demo_stake_exceeds_limit",
    maxStake: Number.isFinite(maxStake) ? maxStake : null,
  }, { status: 422 });

  if (Date.now() - new Date(signal.evaluated_at).getTime() > 45000) return NextResponse.json({ error: "Signal is stale. No Demo order was sent." }, { status: 422 });
  let marketSocket: WebSocket | null = null;
  let ticks: { quote: number; epoch: number }[];
  let candles: { epoch: number; open: number; high: number; low: number; close: number }[];
  try {
    marketSocket = await openDerivPublicSocket();
    const [historyResponse, candleResponse] = await Promise.all([
      requestDerivMessage(marketSocket, { ticks_history: signal.market_symbol, count: 120, end: "latest", style: "ticks" }, "history"),
      requestDerivMessage(marketSocket, { ticks_history: signal.market_symbol, count: 500, end: "latest", granularity: 60, style: "candles" }, "candles"),
    ]);
    const history = object(historyResponse.history);
    const prices = Array.isArray(history?.prices) ? history.prices : [];
    const times = Array.isArray(history?.times) ? history.times : [];
    const candleRows = Array.isArray(candleResponse.candles) ? candleResponse.candles : [];
    ticks = prices.flatMap((quote, index) => Number.isFinite(Number(quote)) && Number.isInteger(Number(times[index])) ? [{ quote: Number(quote), epoch: Number(times[index]) }] : []).sort((a, b) => a.epoch - b.epoch);
    candles = candleRows.flatMap(value => {
      const candle = object(value);
      if (!candle) return [];
      const item = { epoch: Number(candle.epoch), open: Number(candle.open), high: Number(candle.high), low: Number(candle.low), close: Number(candle.close) };
      return Number.isInteger(item.epoch) && [item.open, item.high, item.low, item.close].every(Number.isFinite) ? [item] : [];
    }).sort((a, b) => a.epoch - b.epoch);
  } catch {
    return NextResponse.json({ error: "Deriv live market data could not be verified. No Demo order was sent." }, { status: 502 });
  } finally { if (marketSocket) closeDerivSocket(marketSocket); }
  if (ticks.length < 40 || candles.length < 30) return NextResponse.json({ error: "Deriv did not provide enough current ticks and one-minute candles. No Demo order was sent." }, { status: 422 });
  const latestTick = ticks.at(-1)!;
  const now = Math.floor(Date.now() / 1000);
  if (now - latestTick.epoch > 30 || now < latestTick.epoch - 10 || now - candles.at(-1)!.epoch > 180) return NextResponse.json({ error: "Deriv live ticks or candles are stale. No Demo order was sent." }, { status: 422 });
  const analysis = authoritative.analysis;
  if (analysis.direction !== signal.direction || analysis.risk === "high" || analysis.risk === "unassessed") return NextResponse.json({ error: "Current stored market evidence no longer confirms this signal. Wait for a new analysis." }, { status: 422 });

  const contractType = derivContractTypeForDirection(signalDirection);
  let socket: WebSocket | null = null;
  let tradeId: string | null = null;
  let buyAttempted = false;
  try {
    socket = await openDerivDemoSocket(auth.token, account.account_id);
    const availability = await requestDerivMessage(socket, { contracts_for: signal.market_symbol }, "contracts_for");
    const contractData = object(availability.contracts_for);
    const offeredContracts = Array.isArray(contractData?.available) ? contractData.available : [];
    const supported = offeredContracts.some(item => object(item)?.contract_type === contractType);
    if (!supported) return NextResponse.json({ error: `Deriv does not currently offer ${contractType} for this symbol on the selected Demo account.` }, { status: 422 });

    const proposalMessage = await requestDerivMessage(socket, {
      proposal: 1, amount: requestedStake, basis: "stake", contract_type: contractType, currency: account.currency,
      duration: parsed.data.durationMinutes, duration_unit: "m", underlying_symbol: signal.market_symbol,
    }, "proposal");
    const proposal = object(proposalMessage.proposal);
    const proposalId = typeof proposal?.id === "string" ? proposal.id : "";
    const askPrice = Number(proposal?.ask_price), payout = Number(proposal?.payout);
    if (!/^[\w-]{32,128}$/.test(proposalId) || !Number.isFinite(askPrice) || askPrice <= 0 || askPrice > requestedStake + 0.01 || !Number.isFinite(payout) || payout <= askPrice) return NextResponse.json({ error: "Deriv's fresh proposal failed stake/payout validation. No order was sent." }, { status: 422 });
    if (askPrice > maxStake) return NextResponse.json({ error: `Deriv quoted ${account.currency} ${askPrice.toFixed(2)}, above your Demo maximum of ${account.currency} ${maxStake.toFixed(2)}. Raise Maximum stake in Settings → Demo risk limits or lower the requested stake. No order was sent.`, code: "demo_stake_exceeds_limit", maxStake }, { status: 422 });

    const safeProposal = { id: proposalId, ask_price: askPrice, payout, spot: Number.isFinite(Number(proposal?.spot)) ? Number(proposal?.spot) : null, spot_time: Number.isFinite(Number(proposal?.spot_time)) ? Number(proposal?.spot_time) : null };
    const payoutAnalysis = historicalRate.calibrated
      ? evaluateFixedPayoutExpectedValue({ probabilityLowerBound: historicalRate.lowerBound95!, stake: askPrice, payout })
      : null;
    if (historicalRate.calibrated && !payoutAnalysis?.positive) {
      const details = historicalRate.calibrated && payoutAnalysis
        ? `The conservative historical hit-rate bound is ${(historicalRate.lowerBound95! * 100).toFixed(1)}%, below the ${ (payoutAnalysis.breakEvenProbability * 100).toFixed(1)}% break-even rate for this quote; expected value ${account.currency} ${payoutAnalysis.expectedValue.toFixed(2)} per contract.`
        : `Only ${historicalRate.samples} non-overlapping matured ${signal.direction} outcomes are available; at least 30 are required before payout value can be assessed.`;
      return NextResponse.json({ error: `${details} No proposal was reserved and no trade was purchased.`, payoutAnalysis: { direction: signal.direction, durationMinutes: Number(signal.duration_minutes), samples: historicalRate.samples, observedWinRate: historicalRate.probability, conservativeWinRate: historicalRate.lowerBound95, breakEvenProbability: payoutAnalysis?.breakEvenProbability ?? null, expectedValue: payoutAnalysis?.expectedValue ?? null } }, { status: 422, headers: { "Cache-Control": "private, no-store" } });
    }
    if (!historicalRate.calibrated && parsed.data.executionMode === "AUTOMATION") return NextResponse.json({ error: `Automatic Demo trading needs at least 30 matured ${signal.direction} outcomes for this duration. A manual, confirmed Demo entry remains available; historical probability is currently uncalibrated.`, payoutAnalysis: { direction: signal.direction, durationMinutes: Number(signal.duration_minutes), samples: historicalRate.samples, observedWinRate: null, conservativeWinRate: null, breakEvenProbability: null, expectedValue: null } }, { status: 422, headers: { "Cache-Control": "private, no-store" } });
    const { data: reserved, error: reserveError } = await admin.rpc("reserve_deriv_demo_contract_timed", {
      p_user_id: userId,
      p_signal_id: signal.id, p_account_id: account.account_id, p_currency: account.currency, p_contract_type: contractType,
      p_duration_value: parsed.data.durationMinutes, p_duration_unit: "m", p_stake: askPrice, p_proposal_id: proposalId, p_ask_price: askPrice,
      p_offered_payout: payout, p_spot: safeProposal.spot, p_spot_time: safeProposal.spot_time,
      p_analysis_snapshot: { direction: analysis.direction, risk: analysis.risk, evidence_score: analysis.evidenceScore, evaluated_at: signal.evaluated_at, latest_tick_epoch: latestTick.epoch, candle_count: analysis.candleCount, reasons: analysis.evidence, execution_mode: parsed.data.executionMode, empirical_probability: historicalRate.probability, empirical_lower_bound_95: historicalRate.lowerBound95, calibration_samples: historicalRate.samples, break_even_probability: payoutAnalysis?.breakEvenProbability ?? null, expected_value_lower_bound: payoutAnalysis?.expectedValue ?? null },
      p_proposal_response: safeProposal,
    });
    if (reserveError || typeof reserved !== "string") throw new Error(reserveError?.message ?? "risk_reservation_failed");
    tradeId = reserved;
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const { data: ready, error: readyError } = await admin.rpc("mark_deriv_demo_proposal_ready", { p_trade_id: tradeId, p_expires_at: expiresAt });
    if (readyError || ready !== true) throw new Error("proposal_persistence_failed");
    const { data: begun, error: beginError } = await admin.rpc("begin_deriv_demo_purchase_guarded", { p_trade_id: tradeId, p_user_id: userId });
    if (beginError || begun !== true) {
      await admin.rpc("reject_deriv_demo_proposal", { p_trade_id: tradeId, p_user_id: userId, p_error_code: "demo_purchase_preflight_blocked", p_response: { purchase_sent: false } });
      return NextResponse.json({ error: "Demo risk settings blocked this order or the quote expired. No purchase was sent." }, { status: 409 });
    }
    // The proposal and its buy must use the same authenticated Deriv WebSocket
    // session. Proposal IDs from a closed session can be rejected as unknown.
    buyAttempted = true;
    const buyMessage = await requestDerivMessage(socket, { buy: proposalId, price: askPrice }, "buy");
    const buy = object(buyMessage.buy);
    const contractId = Number(buy?.contract_id), buyPrice = Number(buy?.buy_price), confirmedPayout = Number(buy?.payout);
    if (!Number.isSafeInteger(contractId) || contractId <= 0 || !Number.isFinite(buyPrice) || buyPrice <= 0) throw new Error("buy_response_uncertain");
    const confirmation = { contract_id: contractId, buy_price: buyPrice, payout: Number.isFinite(confirmedPayout) ? confirmedPayout : payout, purchase_time: Number(buy?.purchase_time) };
    const { data: saved, error: saveError } = await admin.rpc("finish_deriv_demo_purchase", { p_trade_id: tradeId, p_contract_id: contractId, p_buy_price: buyPrice, p_payout: Number.isFinite(confirmedPayout) ? confirmedPayout : payout, p_buy_response: confirmation });
    if (saveError || saved !== true) {
      await admin.rpc("mark_deriv_demo_purchase_state", { p_trade_id: tradeId, p_status: "purchase_unknown", p_error_code: "database_confirmation_failed", p_response: confirmation });
      return NextResponse.json({ error: "Deriv confirmed the Demo contract, but PURINE could not save it. Do not retry; refresh contract history to reconcile it.", retryBlocked: true, contractId }, { status: 503 });
    }
    return NextResponse.json({ tradeId, contractId, status: "open", mode: "DEMO", direction: analysis.direction, contractType, stake: buyPrice, payout: Number.isFinite(confirmedPayout) ? confirmedPayout : payout, currency: account.currency, durationMinutes: parsed.data.durationMinutes, calibration: { calibrated: historicalRate.calibrated, samples: historicalRate.samples }, payoutAnalysis: { observedWinRate: historicalRate.probability, conservativeWinRate: historicalRate.lowerBound95, samples: historicalRate.samples, breakEvenProbability: payoutAnalysis?.breakEvenProbability ?? null, expectedValue: payoutAnalysis?.expectedValue ?? null }, systemStatus: centralSystemStatus("MONITORING_CONTRACT", { market: signal.market_symbol, detail: `Deriv confirmed Demo contract ${contractId}; monitoring is active.` }) }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (tradeId) {
      const admin = createAdminClient();
      if (error instanceof DerivRequestError && error.requestType === "buy") {
        await admin.rpc("mark_deriv_demo_purchase_state", { p_trade_id: tradeId, p_status: "rejected", p_error_code: `deriv_${error.code}`.slice(0, 100), p_response: { rejected: true, code: error.code, message: error.providerMessage.slice(0, 240) } });
        return NextResponse.json({ error: `Deriv rejected the Demo purchase (${error.code})${error.providerMessage ? `: ${error.providerMessage}` : "."}`, code: error.code, tradeId }, { status: 422 });
      }
      if (buyAttempted) {
        await admin.rpc("mark_deriv_demo_purchase_state", { p_trade_id: tradeId, p_status: "purchase_unknown", p_error_code: "buy_response_uncertain", p_response: {} });
        return NextResponse.json({ error: "The Deriv purchase response is uncertain. Do not submit again; refresh contract history and balance to reconcile it.", retryBlocked: true, tradeId }, { status: 503 });
      }
      await admin.rpc("reject_deriv_demo_proposal", { p_trade_id: tradeId, p_user_id: userId, p_error_code: "proposal_or_preflight_failed", p_response: { purchase_sent: false } });
      await admin.rpc("mark_deriv_demo_purchase_state", { p_trade_id: tradeId, p_status: "rejected", p_error_code: "proposal_or_preflight_failed", p_response: { purchase_sent: false } });
    }
    const message = error instanceof Error ? error.message : "";
    const code = message.match(/[a-z_]+$/)?.[0] ?? "";
    return NextResponse.json({ error: userSafeError(error), ...(code ? { code } : {}), ...(tradeId ? { tradeId } : {}) }, { status: tradeId ? 422 : 503 });
  } finally { if (socket) closeDerivSocket(socket); }
}
