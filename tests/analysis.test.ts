import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { analyzeMarketData, type CandleObservation, type TickObservation } from "../src/lib/analysis/engine.ts";
import { runWalkForwardBacktest } from "../src/lib/analysis/backtest.ts";
import { createCentralDecision } from "../src/lib/analysis/decision.ts";
import { verifyVisualMarket } from "../src/lib/analysis/visual-verification.ts";

function fixture() {
  const candles: CandleObservation[] = [];
  let price = 100;
  for (let i = 0; i < 50; i++) {
    const open = price;
    price += i % 3 === 0 ? 0.035 : 0.065;
    candles.push({ epoch: 1_700_000_000 + i * 60, open, high: price + 0.02, low: open - 0.02, close: price });
  }
  const ticks: TickObservation[] = Array.from({ length: 50 }, (_, i) => ({ quote: 110 + i * 0.001, epoch: 1_700_000_000 + i }));
  return { candles, ticks };
}

test("insufficient candles always produce WAIT", () => {
  const { ticks, candles } = fixture();
  const result = analyzeMarketData({ ticks, candles: candles.slice(-10) });
  assert.equal(result.direction, "WAIT");
  assert.match(result.explanation, /WAIT/);
  assert.ok(result.rejectionReasons.some(reason => reason.includes("30 valid candles")));
});

test("analysis reports real candle indicators and never labels the score a probability", () => {
  const { ticks, candles } = fixture();
  const result = analyzeMarketData({ ticks, candles });
  assert.equal(result.candleCount, 50);
  assert.ok(result.emaFast !== null && result.emaSlow !== null);
  assert.ok(result.ema50 !== null && result.macd !== null && result.macdSignal !== null && result.bollingerPosition !== null);
  assert.ok(result.rsi14 !== null);
  assert.ok(result.atrPct !== null);
  assert.equal(typeof result.explanation, "string");
  assert.ok(result.evidenceScore <= 90);
});

test("malformed candle OHLC is ignored", () => {
  const { ticks, candles } = fixture();
  candles[49] = { ...candles[49], low: candles[49].high + 1 };
  const result = analyzeMarketData({ ticks, candles });
  assert.equal(result.candleCount, 49);
});

test("tick benchmark reports a real chronological holdout sample", () => {
  const ticks = Array.from({ length: 700 }, (_, i) => ({ quote: 100 + i * 0.02 + Math.sin(i / 3) * 0.005, epoch: 1_700_000_000 + i }));
  const result = runWalkForwardBacktest(ticks);
  assert.match(result.strategyVersion, /tick-benchmark/);
  assert.ok(result.holdout.totalSignals > 0);
  assert.ok(result.holdout.resolvedDirectional > 0);
  assert.ok(result.limitations.some(item => item.includes("does not run the live multi-evidence")));
});

test("confirmed directional outputs require aligned tick, EMA, and structure evidence", () => {
  for (const sign of [1, -1] as const) {
    const candles: CandleObservation[] = [];
    let price = 100;
    for (let i = 0; i < 50; i++) {
      const open = price;
      const move = i === 49 ? 0.075 : i % 2 === 0 ? 0.06 : -0.055;
      price += move * sign;
      candles.push({ epoch: 1_700_000_000 + i * 60, open, high: Math.max(open, price) + 0.01, low: Math.min(open, price) - 0.01, close: price });
    }
    const ticks: TickObservation[] = Array.from({ length: 50 }, (_, i) => ({ quote: 110 + sign * i * 0.0002, epoch: 1_700_000_000 + i }));
    const result = analyzeMarketData({ ticks, candles });
    assert.equal(result.direction, sign > 0 ? "RISE" : "FALL", result.explanation);
    assert.ok(result.invalidation.length > 0);
  }
});

test("stored longer-horizon disagreement forces WAIT", () => {
  const { ticks, candles } = fixture();
  const currentEpoch = ticks.at(-1)!.epoch;
  const result = analyzeMarketData({ ticks, candles, historicalTicks: [
    { quote: 120, epoch: currentEpoch - 86401 },
    { quote: 110, epoch: currentEpoch },
  ] });
  assert.equal(result.direction, "WAIT");
  assert.ok(result.rejectionReasons.some(reason => reason.includes("one-day price movement conflicts")));
});

test("paper migration keeps broker execution out and defines database risk guards", () => {
  const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261205060000_safe_paper_trading.sql"), "utf8");
  assert.match(sql, /security definer[\s\S]*?auth\.uid\(\)/i);
  for (const guard of ["stake_exceeds_limit", "daily_loss_limit_reached", "maximum_drawdown_reached", "consecutive_loss_limit_reached", "maximum_open_trades_reached", "cooldown_active", "paper_emergency_stop", "market_data_stale", "signal_already_used"]) assert.ok(sql.includes(guard), `missing SQL guard: ${guard}`);
  assert.match(sql, /unique \(user_id, signal_id\)/i);
  assert.match(sql, /after insert on public\.market_snapshots/i);
  assert.match(sql, /then stake else -stake/i);
  assert.doesNotMatch(sql, /\b(?:buy|sell)\s*\(/i);
});

test("market persistence is server-verified and unverified legacy signals cannot trade", () => {
  const integrity = readFileSync(join(process.cwd(), "supabase/migrations/20261205080000_verified_market_data.sql"), "utf8");
  const paper = readFileSync(join(process.cwd(), "supabase/migrations/20261205060000_safe_paper_trading.sql"), "utf8");
  const demo = readFileSync(join(process.cwd(), "supabase/migrations/20261205070000_deriv_demo_contracts.sql"), "utf8");
  assert.match(integrity, /revoke insert, update, delete on public\.market_snapshots from anon, authenticated/i);
  assert.match(integrity, /data_verified boolean not null default false/i);
  assert.match(integrity, /alter table public\.market_candles add column if not exists data_verified/i);
  assert.match(paper, /not v_signal\.data_verified/i);
  assert.match(demo, /not v_signal\.data_verified/i);
  assert.match(demo, /grant execute on function public\.reserve_deriv_demo_contract[\s\S]*?to service_role/i);
  assert.doesNotMatch(demo, /grant execute on function public\.reserve_deriv_demo_contract[\s\S]*?to authenticated/i);
});

test("Deriv orders are explicitly Demo-only and use a validated proposal ID", () => {
  const execution = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/route.ts"), "utf8");
  const purchase = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/[id]/purchase/route.ts"), "utf8");
  const transport = readFileSync(join(process.cwd(), "src/lib/deriv/demo-ws.ts"), "utf8");
  const recovery = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/[id]/route.ts"), "utf8");
  assert.match(execution, /openDerivDemoSocket\(auth\.token, account\.account_id\)/);
  assert.match(execution, /account_type\?\.toLowerCase\(\) === "demo"/);
  assert.match(execution, /intent: z\.literal\("quote"\)/);
  assert.match(execution, /mark_deriv_demo_proposal_ready/);
  assert.doesNotMatch(execution, /requestDerivMessage\(socket, \{ buy:/);
  assert.match(purchase, /begin_deriv_demo_purchase/);
  assert.match(purchase, /buy: trade\.proposal_id, price: Number\(trade\.ask_price\)/);
  assert.match(purchase, /trade\.status !== "proposal_ready"/);
  assert.match(execution, /openDerivPublicSocket\(\)/);
  assert.match(execution, /ticks_history: signal\.market_symbol/);
  assert.match(recovery, /statement: 1, action_type: "buy"/);
  assert.match(recovery, /matching\.length !== 1/);
  assert.match(transport, /pathname !== "\/trading\/v1\/options\/ws\/demo"/);
  assert.doesNotMatch(transport, /\/trading\/v1\/options\/ws\/real/);
});

test("main application has no paper-trading API routes", () => {
  assert.equal(existsSync(join(process.cwd(), "src/app/api/paper/trades/route.ts")), false);
  assert.equal(existsSync(join(process.cwd(), "src/app/api/paper/risk/route.ts")), false);
});

test("Deriv OAuth rejects a PAT-as-client-ID and checks the exact deployed callback path", () => {
  const oauth = readFileSync(join(process.cwd(), "src/app/api/deriv/oauth/start/route.ts"), "utf8");
  assert.match(oauth, /clientId\?\.toLowerCase\(\)\.startsWith\("pat_"\)/);
  assert.match(oauth, /callback\.pathname !== "\/api\/deriv\/oauth\/callback"/);
  assert.match(oauth, /callback\.origin !== origin/);
  assert.match(oauth, /https:\/\/auth\.deriv\.com\/oauth2\/auth/);
});

test("Deriv login backfills legacy broker mappings through the identity migration RPC", () => {
  const identity = readFileSync(join(process.cwd(), "src/lib/deriv/identity.ts"), "utf8");
  assert.match(identity, /p_preferred_user_id: preferredUserId \?\? mappedUsers\[0\] \?\? null/);
});

test("chart stays clear of repeated AI signal markers and retains confirmed Deriv contract IDs", () => {
  const chart = readFileSync(join(process.cwd(), "src/components/dashboard/deriv-candlestick-chart.tsx"), "utf8");
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  assert.doesNotMatch(chart, /signal\.evaluated_at|AI \$\{signal\.direction\}/);
  assert.match(chart, /DERIV DEMO ENTRY #\$\{trade\.contract_id\}/);
  assert.match(chart, /\$\{trade\.id\}:settlement/);
  assert.match(terminal, /signal_id: trade\.signal_id/);
});

test("Trade scan uses verified Deriv analysis and only enables a fresh matching quote request", () => {
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  const evaluate = readFileSync(join(process.cwd(), "src/app/api/analysis/evaluate/route.ts"), "utf8");
  const snapshot = readFileSync(join(process.cwd(), "src/app/api/market/snapshots/route.ts"), "utf8");
  const migration = readFileSync(join(process.cwd(), "supabase/migrations/20261206100000_time_horizon_signal_outcomes.sql"), "utf8");
  const execution = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/route.ts"), "utf8");
  assert.match(terminal, /fetch\("\/api\/analysis\/evaluate"/);
  assert.match(terminal, /SCAN MARKET/);
  assert.match(terminal, /freshScan\.direction !== "WAIT"/);
  assert.match(terminal, /scanResult\.durationMinutes === contractDurationMinutes/);
  assert.match(terminal, /executeDemo\(freshScan\.signalId\)/);
  assert.match(terminal, /useState\(5\)/);
  assert.match(evaluate, /outcome_horizon_seconds: parsed\.data\.durationMinutes \* 60/);
  assert.match(snapshot, /laterTicks\.find\(tick => tick\.observed_at >= targetTime\)/);
  assert.match(migration, /outcome_horizon_seconds integer/);
  assert.match(execution, /Number\(signal\.duration_minutes\) !== parsed\.data\.durationMinutes/);
});

test("Demo manual and AI close paths verify an open sellable contract and use configured exit guards", () => {
  const closeRoute = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/[id]/close/route.ts"), "utf8");
  const closeMigration = readFileSync(join(process.cwd(), "supabase/migrations/20261206110000_demo_contract_early_close_guard.sql"), "utf8");
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  assert.match(closeRoute, /openDerivDemoSocket/);
  assert.match(closeRoute, /is_valid_to_sell !== true/);
  assert.match(closeRoute, /sell: contractId, price: 0/);
  assert.match(closeMigration, /begin_deriv_demo_close/);
  assert.match(terminal, /reachedTakeProfit/);
  assert.match(terminal, /reachedStopLoss/);
  assert.match(terminal, /Close contract/);
});

test("Demo performance is complete and grouped by account and currency", () => {
  const migration = readFileSync(join(process.cwd(), "supabase/migrations/20261205110000_demo_performance_and_breakeven.sql"), "utf8");
  const route = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/route.ts"), "utf8");
  const dashboard = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  assert.match(migration, /security invoker[\s\S]*?where t\.user_id=auth\.uid\(\)[\s\S]*?group by t\.account_id,t\.currency/i);
  assert.match(migration, /realized_payout_total numeric/);
  assert.match(migration, /status in \('won','lost','sold','breakeven'\)/);
  assert.match(route, /rpc\("get_deriv_demo_performance"\)/);
  assert.match(dashboard, /row\.account_id === selectedDemoAccountId/);
  assert.match(dashboard, /breakeven_contracts/);
});

test("screen observation requires consent, stays transient, cross-checks the central engine, and fails closed", () => {
  const route = readFileSync(join(process.cwd(), "src/app/api/analysis/visual/route.ts"), "utf8");
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  assert.match(terminal, /getDisplayMedia\(\{ video:/);
  assert.match(terminal, /audio: false/);
  assert.match(terminal, /addEventListener\("ended", stopScreenShare/);
  assert.match(terminal, /screenRequestRef\.current\?\.abort\(\)/);
  assert.match(terminal, /setTimeout\(\(\) => void captureVisualFrame\(\), 15_000\)/);
  assert.match(route, /getClaims\(\)/);
  assert.match(route, /store: false/);
  assert.match(route, /fetchDerivMultiTimeframeData\(expectedSymbol, \[60, 300, 900, 3600, expectedTimeframe\]\)/);
  assert.match(route, /analyzeAcrossTimeframes\(/);
  assert.match(route, /analyzeAcrossTimeframes\(\{ ticks: marketData\.ticks, candlesByTimeframe: marketData\.candlesByTimeframe, primaryTimeframe: expectedTimeframe, historicalTicks \}\)/);
  for (const gate of ["expectedSymbol", "expectedTimeframe", "expectedStake", "expectedCurrency", "expectedAccountMode", "visiblePrice", "chartTrend", "candlePattern"]) assert.ok(route.includes(gate), `missing visual/API verification: ${gate}`);
  assert.match(route, /createCentralDecision\(/);
  assert.match(route, /verifyVisualMarket\(/);
  assert.match(route, /executionAllowed: false/);
  assert.match(route, /executionAllowed: false/);
  assert.doesNotMatch(route, /\.from\([^)]*\)\.(?:insert|upsert)\(/);
  assert.match(terminal, /screenShareActive \? freshVisualResult\?\.decision\.direction \?\? "WAIT"/);
});

test("Demo automation arms explicitly and routes every order through guarded Demo execution", () => {
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  const purchase = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/[id]/purchase/route.ts"), "utf8");
  const guard = readFileSync(join(process.cwd(), "supabase/migrations/20261205120000_demo_purchase_stop_guard.sql"), "utf8");
  assert.match(terminal, /window\.confirm\(`Arm Demo automation/);
  assert.match(terminal, /trading_enabled \|\| demoRisk\.emergency_stop/);
  assert.match(terminal, /intent: "quote", signalId, accountId/);
  assert.match(terminal, /\/api\/deriv\/demo\/trades\/\$\{quote\.tradeId\}\/purchase/);
  assert.match(terminal, /CURRENT TAB SESSION/);
  assert.match(terminal, /if \(pageMode === "trade"\) return;[\s\S]*setAutomationActive\(false\)/);
  assert.match(purchase, /begin_deriv_demo_purchase_guarded/);
  assert.match(guard, /select \* into v_settings[\s\S]*for update/i);
  assert.match(guard, /not v_settings\.trading_enabled or v_settings\.emergency_stop/i);
  assert.match(guard, /to service_role/i);
});


test("central decision forces WAIT on unknown or conflicting verification and carries risk and learning context", () => {
  const { ticks, candles } = fixture();
  const analysis = analyzeMarketData({ ticks, candles });
  const base = {
    analysis, market: "R_100", timeframeSeconds: 60, evaluatedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 40_000).toISOString(),
    performance: { availability: "VERIFIED" as const, resolvedDirectionalSignals: 12, correctDirectionalSignals: 8, directionalHitRate: 2 / 3, verifiedDemoContracts: 4, realizedDemoProfitLoss: -1.2, confidenceCalibrationAvailable: false as const },
    risk: { level: analysis.risk, tradingEnabled: true, emergencyStop: false, maxStake: 2, dailyLossLimit: 20, maxOpenContracts: 1, sessionLimits: "ENFORCED_BY_DERIV_DEMO_RISK_ENGINE" as const },
    contract: { stake: 1, currency: "USD", durationValue: 1, durationUnit: "m" as const, accountMode: "DEMO" as const },
  };
  const unknown = createCentralDecision({ ...base, apiVerification: "VERIFIED", visualVerification: "UNKNOWN" });
  assert.equal(unknown.direction, "WAIT");
  assert.equal(unknown.contractParameters, null);
  assert.equal(unknown.priorPerformance.verifiedDemoContracts, 4);
  const conflict = createCentralDecision({ ...base, apiVerification: "DISAGREEMENT", visualVerification: "VERIFIED" });
  assert.equal(conflict.direction, "WAIT");
  const timeframeConflict = createCentralDecision({ ...base, apiVerification: "VERIFIED", visualVerification: "NOT_SHARED", timeframeConfirmation: { status: "CONFLICT", alignedTimeframes: [300], conflictTimeframes: [900], unavailableTimeframes: [3600] } });
  assert.equal(timeframeConflict.direction, "WAIT");
  assert.equal(timeframeConflict.contractParameters, null);
  assert.ok(timeframeConflict.rejectionReasons.some(reason => reason.includes("Higher-timeframe")));
  const timeframeUnknown = createCentralDecision({ ...base, apiVerification: "VERIFIED", visualVerification: "NOT_SHARED", timeframeConfirmation: { status: "INSUFFICIENT", alignedTimeframes: [], conflictTimeframes: [], unavailableTimeframes: [300, 900, 3600] } });
  assert.equal(timeframeUnknown.direction, "WAIT");
});

test("central system status is derived from analysis and verified Demo contract events", () => {
  const evaluate = readFileSync(join(process.cwd(), "src/app/api/analysis/evaluate/route.ts"), "utf8");
  const contracts = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/route.ts"), "utf8");
  const purchase = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/[id]/purchase/route.ts"), "utf8");
  const close = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/[id]/close/route.ts"), "utf8");
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  assert.match(evaluate, /decision\.direction === "WAIT" \? "WAITING_FOR_OPPORTUNITY" : "OPPORTUNITY_DETECTED"/);
  assert.match(contracts, /openTrade \? "MONITORING_CONTRACT"/);
  assert.match(contracts, /proposal \? "AWAITING_CONFIRMATION"/);
  assert.match(contracts, /recentlySettled \? "RECORDING_SETTLEMENT"/);
  assert.match(purchase, /centralSystemStatus\("MONITORING_CONTRACT"/);
  assert.match(close, /centralSystemStatus\("RECORDING_SETTLEMENT"/);
  assert.match(terminal, /systemStatus\.state\.replaceAll\("_", " "\)/);
});

test("visual checks distinguish uncertain readings from verified mismatches", () => {
  const visual = { chartVisible: true, marketSymbol: "R_50", timeframeSeconds: 60, visiblePrice: 100, visibleStake: 1, visibleCurrency: "USD", accountMode: "DEMO" as const, chartTrend: "UP" as const, candlePattern: "bullish engulfing", confidence: 0.9 };
  const args = { expectedSymbol: "R_50", expectedTimeframe: 60, expectedStake: 1, expectedCurrency: "USD", expectedAccountMode: "DEMO" as const, apiFresh: true, apiPrice: 100, apiDirection: "RISE" as const };
  assert.equal(verifyVisualMarket({ ...args, visual: { ...visual, confidence: 0.4 }, apiPrice: 101 }).overallVerification, "UNKNOWN");
  assert.equal(verifyVisualMarket({ ...args, visual: { ...visual, marketSymbol: "R_100" } }).overallVerification, "DISAGREEMENT");
  assert.equal(verifyVisualMarket({ ...args, visual: { ...visual, visiblePrice: 1000 } }).apiVerification, "DISAGREEMENT");
});


test("Rise/Fall Demo contracts use clock time for proposals and store the selected duration unit", () => {
  const route = readFileSync(join(process.cwd(), "src/app/api/deriv/demo/trades/route.ts"), "utf8");
  const migration = readFileSync(join(process.cwd(), "supabase/migrations/20261205140000_demo_time_based_durations.sql"), "utf8");
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  assert.match(route, /duration: parsed\.data\.durationMinutes, duration_unit: "m"/);
  assert.match(route, /reserve_deriv_demo_contract_timed/);
  assert.match(route, /p_duration_value: parsed\.data\.durationMinutes, p_duration_unit: "m"/);
  assert.match(migration, /add column if not exists duration_value integer/i);
  assert.match(migration, /add column if not exists duration_unit text/i);
  assert.match(migration, /duration_ticks drop not null/i);
  assert.match(terminal, /Contract time<select/);
  assert.match(terminal, /durationMinutes: contractDurationMinutesRef\.current/);
});


test("simplified workspace keeps four destinations and separates dashboard, activity, and settings", () => {
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  const activity = readFileSync(join(process.cwd(), "src/app/activity/page.tsx"), "utf8");
  const settings = readFileSync(join(process.cwd(), "src/components/settings/trading-settings.tsx"), "utf8");
  assert.match(terminal, /Dashboard<\/Link>[\s\S]*Trade<\/Link>[\s\S]*Activity<\/Link>[\s\S]*Settings<\/Link>/);
  assert.match(terminal, /AI MARKET ANALYSIS/);
  assert.match(terminal, /Only broker-confirmed purchases appear as trades/);
  assert.match(terminal, /pageMode === "activity"/);
  assert.match(activity, /pageMode="activity"/);
  assert.match(settings, /\/api\/deriv\/demo\/risk/);
  assert.match(settings, /max_drawdown/);
  assert.match(settings, /Screen observation starts only after browser permission/);
  assert.match(terminal, /Runs only in an armed current Trade page session/);
});
