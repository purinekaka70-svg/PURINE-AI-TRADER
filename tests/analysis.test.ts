import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { analyzeMarketData, type CandleObservation, type TickObservation } from "../src/lib/analysis/engine.ts";
import { runWalkForwardBacktest } from "../src/lib/analysis/backtest.ts";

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

test("chart markers retain the source signal and confirmed Deriv contract IDs", () => {
  const chart = readFileSync(join(process.cwd(), "src/components/dashboard/deriv-candlestick-chart.tsx"), "utf8");
  const terminal = readFileSync(join(process.cwd(), "src/components/dashboard/terminal.tsx"), "utf8");
  assert.match(chart, /id: `signal:\$\{signal\.id\}`/);
  assert.match(chart, /DERIV DEMO ENTRY #\$\{trade\.contract_id\}/);
  assert.match(chart, /\$\{trade\.id\}:settlement/);
  assert.match(terminal, /signal_id: trade\.signal_id/);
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
