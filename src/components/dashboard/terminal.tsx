"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { BrandMark } from "@/components/brand/brand-mark";
import { CircleHelp, Clock3, LineChart, LogOut, Radio, Settings2, ShieldCheck, Wifi, WifiOff } from "lucide-react";
import { analyzeMarketData } from "@/lib/analysis/engine";
import { DerivCandlestickChart, type Candle, type CandleTimeframe, type ChartSignal } from "@/components/dashboard/deriv-candlestick-chart";

type Market = { symbol: string; displayName: string };
type Tick = { quote: number; epoch: number };
type CandleHistoryRequest = { symbol: string; timeframe: CandleTimeframe; startEpoch: number; candles: Candle[]; oldestFetchedEpoch: number | null };
type Props = { userLabel: string; signOutAction: () => Promise<void>; derivError?: string; derivConnected?: boolean };
type StoredSignal = { id: string; market_name: string; direction: "RISE" | "FALL" | "WAIT"; evaluated_at: string; evidence_score: number; outcome: "win" | "loss" | "neutral" | null; risk_level: string };
type RiskEvent = { id: string; severity: string; event_type: string; created_at: string; details: Record<string, unknown> };
type JournalEntry = { id: string; market_symbol: string; direction: "RISE" | "FALL" | "WAIT"; notes: string; hypothetical: boolean; result: "win" | "loss" | "breakeven" | "unresolved"; created_at: string };
type Performance = { resolvedDirectionalSignals: number; correctDirectionalSignals: number; directionalHitRate: number | null };
type BacktestSummary = { totalSignals: number; resolvedDirectional: number; correctDirectional: number; directionalHitRate: number | null; coveragePct: number; maxConsecutiveLosses: number };
type BacktestReport = { strategyVersion: string; selectedCandidate: string; sampleCount: number; training: BacktestSummary; holdout: BacktestSummary; limitations: string[] };
type DemoRisk = { trading_enabled: boolean; emergency_stop: boolean; max_stake: number; daily_loss_limit: number; max_drawdown: number; max_consecutive_losses: number; max_open_contracts: number; max_daily_trades: number; cooldown_seconds: number };
type DemoTrade = { id: string; signal_id: string; account_id: string; market_symbol: string; direction: "RISE" | "FALL"; currency: string; duration_ticks: number; stake: number; offered_payout?: number | null; profit_loss: number | null; status: string; created_at: string; opened_at: string | null; closed_at: string | null; contract_id: number | null };
type DemoProposal = { tradeId: string; signalId: string; accountId: string; symbol: string; direction: "RISE" | "FALL"; contractType: "CALL" | "PUT"; currency: string; stake: number; payout: number; durationTicks: number; expiresAt: number };

function records(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter((v): v is Record<string, unknown> => Boolean(v) && typeof v === "object");
  if (value && typeof value === "object") {
    for (const item of Object.values(value as Record<string, unknown>)) if (Array.isArray(item)) return item.filter((v): v is Record<string, unknown> => Boolean(v) && typeof v === "object");
    return [value as Record<string, unknown>];
  }
  return [];
}

export function DashboardTerminal({ userLabel, signOutAction, derivError, derivConnected }: Props) {
  const [status, setStatus] = useState<"connecting" | "connected" | "disconnected">("connecting");
  const [markets, setMarkets] = useState<Market[]>([]);
  const [symbol, setSymbol] = useState("");
  const [ticks, setTicks] = useState<Tick[]>([]);
  const [historicalTicks, setHistoricalTicks] = useState<Tick[]>([]);
  const [timeframe, setTimeframe] = useState<CandleTimeframe>(60);
  const [candles, setCandles] = useState<Candle[]>([]);
  const [candlesLoading, setCandlesLoading] = useState(false);
  const [candlesError, setCandlesError] = useState("");
  const [error, setError] = useState(derivError ?? "");
  const [accountStatus, setAccountStatus] = useState<"checking" | "connected" | "disconnected" | "error">("checking");
  const [accounts, setAccounts] = useState<Record<string, unknown>[]>([]);
  const [signals, setSignals] = useState<StoredSignal[]>([]);
  const [riskEvents, setRiskEvents] = useState<RiskEvent[]>([]);
  const [journal, setJournal] = useState<JournalEntry[]>([]);
  const [journalError, setJournalError] = useState("");
  const [journalSaving, setJournalSaving] = useState(false);
  const [backtest, setBacktest] = useState<BacktestReport | null>(null);
  const [backtestError, setBacktestError] = useState("");
  const [backtestRunning, setBacktestRunning] = useState(false);
  const [performance, setPerformance] = useState<Performance>({ resolvedDirectionalSignals: 0, correctDirectionalSignals: 0, directionalHitRate: null });
  const [analysisError, setAnalysisError] = useState("");
  const [demoRisk, setDemoRisk] = useState<DemoRisk>({ trading_enabled: false, emergency_stop: true, max_stake: 2, daily_loss_limit: 20, max_drawdown: 50, max_consecutive_losses: 3, max_open_contracts: 1, max_daily_trades: 10, cooldown_seconds: 300 });
  const [demoTrades, setDemoTrades] = useState<DemoTrade[]>([]);
  const [demoStake, setDemoStake] = useState("1");
  const [selectedDemoAccountId, setSelectedDemoAccountId] = useState("");
  const [demoProposal, setDemoProposal] = useState<DemoProposal | null>(null);
  const [demoError, setDemoError] = useState("");
  const [demoBusy, setDemoBusy] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const symbolRef = useRef("");
  const marketNameRef = useRef("");
  const marketsRef = useRef<Market[]>([]);
  const preferredMarketRef = useRef<string | null>(null);
  const settingsReadyRef = useRef(false);
  const tickWindowRef = useRef<Tick[]>([]);
  const tickSerialRef = useRef(0);
  const subscriptionRef = useRef<string | null>(null);
  const pendingTicksRef = useRef<(Tick & { symbol: string })[]>([]);
  const retryRef = useRef(0);
  const manualCloseRef = useRef(false);
  const timeframeRef = useRef<CandleTimeframe>(60);
  const activeCandleRequestRef = useRef<number | null>(null);
  const candleRequestSerialRef = useRef(100);
  const candleHistoryRef = useRef<CandleHistoryRequest | null>(null);
  const candlesRef = useRef<Candle[]>([]);
  const latestTickRef = useRef<Tick | null>(null);

  useEffect(() => { symbolRef.current = symbol; }, [symbol]);
  useEffect(() => { timeframeRef.current = timeframe; }, [timeframe]);
  useEffect(() => { candlesRef.current = candles; }, [candles]);

  const loadAccount = useCallback(async () => {
    setAccountStatus("checking");
    try {
      const response = await fetch("/api/deriv/account", { cache: "no-store" });
      const data = await response.json() as { connected?: boolean; accounts?: unknown; error?: string; expired?: boolean };
      if (!response.ok || !data.connected) { setAccounts([]); setAccountStatus(data.error || data.expired ? "error" : "disconnected"); if (data.error) setError(data.error); else if (data.expired) setError("Your Deriv authorization expired. Reconnect to view account information."); return; }
      setAccounts(records(data.accounts)); setAccountStatus("connected");
    } catch { setAccountStatus("error"); setError("Could not check Deriv account authorization."); }
  }, []);

  useEffect(() => { void loadAccount(); }, [loadAccount]);

  useEffect(() => {
    let active = true;
    fetch("/api/settings", { cache: "no-store", signal: AbortSignal.timeout(8000) }).then(async response => {
      if (!response.ok) return null;
      return await response.json() as { selectedMarket?: string | null };
    }).then(settings => {
      if (!active) return;
      preferredMarketRef.current = settings?.selectedMarket ?? null;
      const preferred = marketsRef.current.find(item => item.symbol === preferredMarketRef.current);
      if (!symbolRef.current && marketsRef.current.length) setSymbol((preferred ?? marketsRef.current[0]).symbol);
    }).catch(() => undefined).finally(() => { if (active) settingsReadyRef.current = true; });
    return () => { active = false; };
  }, []);

  const loadSignalHistory = useCallback(async (market: string) => {
    if (!market) return;
    try {
      const response = await fetch(`/api/analysis/history?symbol=${encodeURIComponent(market)}`, { cache: "no-store" });
      if (!response.ok) return;
      const result = await response.json() as { signals?: StoredSignal[]; riskEvents?: RiskEvent[]; historicalTicks?: Tick[]; performance?: Performance };
      if (symbolRef.current !== market) return;
      setSignals(result.signals ?? []);
      setRiskEvents(result.riskEvents ?? []);
      setHistoricalTicks(result.historicalTicks ?? []);
      if (result.performance) setPerformance(result.performance);
    } catch { /* History is unavailable until Supabase has been configured. */ }
  }, []);

  const evaluateWindow = useCallback(async (market: string, marketName: string, window: Tick[]) => {
    try {
      const response = await fetch("/api/analysis/evaluate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ symbol: market, marketName, timeframe: timeframeRef.current, ticks: window, candles: candlesRef.current.slice(-120).map(c => ({ epoch: Number(c.time), open: c.open, high: c.high, low: c.low, close: c.close })) }) });
      const result = await response.json() as { error?: string };
      if (!response.ok) { setAnalysisError(result.error ?? "Analysis could not be saved."); return; }
      setAnalysisError("");
      void loadSignalHistory(market);
    } catch { setAnalysisError("Signal history is temporarily unavailable."); }
  }, [loadSignalHistory]);

  const persistCandles = useCallback(async (market: string, period: CandleTimeframe, history: Candle[]) => {
    const bars = history.filter(c => Number(c.time) >= Math.floor(Date.now() / 1000) - 7 * 86400).map(c => ({ epoch: Number(c.time), open: c.open, high: c.high, low: c.low, close: c.close }));
    for (let offset = 0; offset < bars.length; offset += 500) {
      try {
        const response = await fetch("/api/market/candles", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ symbol: market, timeframe: period, candles: bars.slice(offset, offset + 500) }) });
        if (!response.ok) { setCandlesError("Candle history is visible but could not be saved for historical analysis."); return; }
      } catch { setCandlesError("Candle history is visible but could not be saved for historical analysis."); return; }
    }
  }, []);

  const loadJournal = useCallback(async (market: string) => {
    if (!market) return;
    try {
      const response = await fetch(`/api/journal?symbol=${encodeURIComponent(market)}`, { cache: "no-store" });
      if (!response.ok) return;
      const result = await response.json() as { entries?: JournalEntry[] };
      if (symbolRef.current === market) setJournal(result.entries ?? []);
    } catch { /* Journal is unavailable until Supabase has been configured. */ }
  }, []);

  const loadDemo = useCallback(async () => {
    try {
      const [riskResponse, tradesResponse] = await Promise.all([fetch("/api/deriv/demo/risk", { cache: "no-store" }), fetch("/api/deriv/demo/trades", { cache: "no-store" })]);
      const riskData = await riskResponse.json() as { settings?: DemoRisk };
      const tradeData = await tradesResponse.json() as { trades?: DemoTrade[] };
      if (riskData.settings) setDemoRisk(riskData.settings);
      if (tradesResponse.ok) setDemoTrades(tradeData.trades ?? []);
      else setDemoError("Deriv Demo trade history is unavailable. Apply migration 20261205070000.");
    } catch { setDemoError("Deriv Demo trading service is unavailable."); }
  }, []);

  useEffect(() => {
    const openTrades = demoTrades.filter(trade => trade.status === "open");
    if (!openTrades.length) return;
    const timer = setInterval(async () => {
      const results = await Promise.all(openTrades.map(async trade => {
        try {
          const response = await fetch(`/api/deriv/demo/trades/${trade.id}`, { cache: "no-store" });
          if (!response.ok) return false;
          const result = await response.json() as { contract?: { is_sold?: boolean; is_expired?: boolean } };
          return Boolean(result.contract?.is_sold || result.contract?.is_expired);
        } catch { return false; }
      }));
      await loadDemo();
      if (results.some(Boolean)) await loadAccount();
    }, 20000);
    return () => clearInterval(timer);
  }, [demoTrades, loadDemo, loadAccount]);

  const saveDemoRisk = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const next: DemoRisk = { ...demoRisk, max_stake: Number(form.get("max_stake")), daily_loss_limit: Number(form.get("daily_loss_limit")), max_drawdown: Number(form.get("max_drawdown")), max_consecutive_losses: Number(form.get("max_consecutive_losses")), max_open_contracts: Number(form.get("max_open_contracts")), max_daily_trades: Number(form.get("max_daily_trades")), cooldown_seconds: Number(form.get("cooldown_seconds")) };
    const response = await fetch("/api/deriv/demo/risk", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(next) });
    const result = await response.json() as { error?: string; settings?: DemoRisk };
    if (!response.ok) { setDemoError(result.error ?? "Demo limits could not be saved."); return; }
    setDemoRisk(result.settings ?? next); setDemoError("");
  };

  const toggleDemoStop = async () => {
    const next = { ...demoRisk, emergency_stop: !demoRisk.emergency_stop, trading_enabled: true };
    const response = await fetch("/api/deriv/demo/risk", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(next) });
    const result = await response.json() as { error?: string; settings?: DemoRisk };
    if (!response.ok) { setDemoError(result.error ?? "Demo stop could not be updated."); return; }
    setDemoRisk(result.settings ?? next); setDemoError("");
  };

  const executeDemo = async (signalId: string) => {
    if (demoBusy) return;
    const demoAccount = accounts.find(account => String(account.account_id ?? "") === selectedDemoAccountId && (String(account.account_type ?? account.type ?? "").toLowerCase() === "demo" || account.is_virtual === true));
    if (!demoAccount) { setDemoError("No verified Demo Options account is available."); return; }
    setDemoBusy(true); setDemoError("");
    try {
      const response = await fetch("/api/deriv/demo/trades", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ intent: "quote", signalId, accountId: demoAccount.account_id, stake: Number(demoStake), durationTicks: 10 }) });
      const result = await response.json() as { error?: string; tradeId?: string; direction?: "RISE" | "FALL"; contractType?: "CALL" | "PUT"; stake?: number; payout?: number; currency?: string; durationTicks?: number };
      if (!response.ok) { setDemoError(result.error ?? "Demo order was rejected."); await loadDemo(); return; }
      if (!result.tradeId || !result.direction || !result.contractType || !result.stake || !result.payout || !result.currency || !result.durationTicks) { setDemoError("Deriv proposal details were incomplete. No purchase was submitted."); return; }
      setDemoProposal({ tradeId: result.tradeId, signalId, accountId: demoAccount.account_id as string, symbol, direction: result.direction, contractType: result.contractType, currency: result.currency, stake: result.stake, payout: result.payout, durationTicks: result.durationTicks, expiresAt: Date.now() + 60_000 });
      await loadDemo();
    } catch { setDemoError("Deriv proposal request failed. No purchase was submitted."); }
    finally { setDemoBusy(false); }
  };

  const confirmDemoPurchase = async () => {
    if (!demoProposal || demoBusy) return;
    if (Date.now() >= demoProposal.expiresAt) { setDemoProposal(null); setDemoError("The Deriv proposal expired. Request a fresh signal and proposal."); return; }
    setDemoBusy(true); setDemoError("");
    try {
      const response = await fetch(`/api/deriv/demo/trades/${demoProposal.tradeId}/purchase`, { method: "POST", headers: { "content-type": "application/json" }, cache: "no-store", body: JSON.stringify({}) });
      const result = await response.json() as { error?: string; contractId?: number; status?: string };
      if (!response.ok) { setDemoError(result.error ?? "Deriv did not confirm a purchase. Check contract history before retrying."); await loadDemo(); return; }
      setDemoProposal(null);
      setDemoError(result.contractId ? `Deriv confirmed Demo contract #${result.contractId}.` : "Deriv purchase confirmation saved.");
      await Promise.all([loadDemo(), loadAccount()]);
    } catch { setDemoError("Purchase response is uncertain. Do not submit again; reconcile the Demo statement."); }
    finally { setDemoBusy(false); }
  };

  const submitJournal = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!symbol) return;
    const form = event.currentTarget;
    setJournalSaving(true);
    setJournalError("");
    const formData = new FormData(form);
    try {
      const response = await fetch("/api/journal", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ marketSymbol: symbol, direction: formData.get("direction"), notes: formData.get("notes"), hypothetical: formData.get("hypothetical") === "true", result: formData.get("result"), signalId: formData.get("signalId") || null }) });
      const result = await response.json() as { entry?: JournalEntry; error?: string };
      if (!response.ok || !result.entry) { setJournalError(result.error ?? "Journal entry could not be saved."); return; }
      setJournal(previous => [result.entry!, ...previous].slice(0, 50));
      form.reset();
    } catch { setJournalError("Journal is temporarily unavailable."); }
    finally { setJournalSaving(false); }
  };

  const runBacktest = async () => {
    if (!symbol || backtestRunning) return;
    setBacktestRunning(true);
    setBacktestError("");
    try {
      const response = await fetch("/api/backtests", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ symbol }) });
      const result = await response.json() as { report?: BacktestReport; error?: string };
      if (!response.ok || !result.report) { setBacktestError(result.error ?? "Backtest could not be completed."); return; }
      setBacktest(result.report);
    } catch { setBacktestError("Backtest service is unavailable."); }
    finally { setBacktestRunning(false); }
  };

  useEffect(() => {
    symbolRef.current = symbol;
    marketNameRef.current = markets.find(item => item.symbol === symbol)?.displayName ?? symbol;
    if (symbol && settingsReadyRef.current) {
      void fetch("/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ selectedMarket: symbol }) });
    }
  }, [symbol, markets]);

  useEffect(() => {
    tickWindowRef.current = [];
    tickSerialRef.current = 0;
    setAnalysisError("");
    setTicks([]);
    setCandles([]);
    setCandlesError("");
    setCandlesLoading(Boolean(symbol));
    latestTickRef.current = null;
    setSignals([]);
    setRiskEvents([]);
    setJournal([]);
    setPerformance({ resolvedDirectionalSignals: 0, correctDirectionalSignals: 0, directionalHitRate: null });
    if (symbol) void loadSignalHistory(symbol);
    if (symbol) void loadJournal(symbol);
    void loadDemo();
  }, [symbol, loadSignalHistory, loadJournal, loadDemo]);

  const flushMarketHistory = useCallback(async () => {
    const queued = pendingTicksRef.current.splice(0, 50);
    if (!queued.length) return;
    let failed = false;
    const bySymbol = new Map<string, Tick[]>();
    for (const item of queued) bySymbol.set(item.symbol, [...(bySymbol.get(item.symbol) ?? []), { quote: item.quote, epoch: item.epoch }]);
    for (const [market, ticks] of bySymbol) {
      try {
        const response = await fetch("/api/market/snapshots", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ symbol: market, ticks }) });
        if (!response.ok) failed = true;
        else { void loadSignalHistory(market); }
      } catch { failed = true; }
    }
    if (failed) pendingTicksRef.current = [...queued, ...pendingTicksRef.current].slice(-250);
  }, [loadSignalHistory]);

  useEffect(() => {
    const timer = setInterval(() => { void flushMarketHistory(); }, 15000);
    return () => { clearInterval(timer); void flushMarketHistory(); };
  }, [flushMarketHistory]);

  useEffect(() => {
    manualCloseRef.current = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let connectTimer: ReturnType<typeof setTimeout> | undefined;
    let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
    const connect = () => {
      if (manualCloseRef.current) return;
      setStatus("connecting");
      const ws = new WebSocket("wss://api.derivws.com/trading/v1/options/ws/public");
      wsRef.current = ws;
      connectTimer = setTimeout(() => { if (ws.readyState === WebSocket.CONNECTING) ws.close(); }, 15000);
      ws.onopen = () => {
        clearTimeout(connectTimer);
        retryRef.current = 0;
        setStatus("connected");
        setError("");
        ws.send(JSON.stringify({ active_symbols: "brief", req_id: 1 }));
        heartbeatTimer = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ ping: 1, req_id: Date.now() % 1000000 })); }, 25000);
      };
      ws.onmessage = event => {
        try {
          const msg = JSON.parse(String(event.data)) as Record<string, unknown>;
          if (msg.error && typeof msg.error === "object") {
            const item = msg.error as { message?: unknown };
            setError(typeof item.message === "string" ? item.message : "Deriv returned a market-data error.");
            if (msg.req_id === activeCandleRequestRef.current) {
              setCandles(candleHistoryRef.current?.candles ?? []);
              setCandlesLoading(false);
              setCandlesError(candleHistoryRef.current?.candles.length ? "Deriv returned partial candle history; older bars could not be loaded." : typeof item.message === "string" ? item.message : "Deriv candle history is unavailable.");
            }
            return;
          }
          if (msg.msg_type === "candles" && msg.req_id === activeCandleRequestRef.current && Array.isArray(msg.candles)) {
            const parsed = msg.candles.flatMap((value): Candle[] => {
              if (!value || typeof value !== "object") return [];
              const candle = value as Record<string, unknown>;
              const time = Number(candle.epoch ?? candle.time);
              const open = Number(candle.open), high = Number(candle.high), low = Number(candle.low), close = Number(candle.close);
              if (![time, open, high, low, close].every(Number.isFinite) || time <= 0 || low <= 0 || high < low) return [];
              return [{ time: Math.floor(time / timeframeRef.current) * timeframeRef.current as Candle["time"], open, high, low, close }];
            });
            const deduped = [...new Map(parsed.map(candle => [Number(candle.time), candle])).values()].sort((a, b) => Number(a.time) - Number(b.time));
            const history = candleHistoryRef.current;
            if (!history || history.symbol !== symbolRef.current || history.timeframe !== timeframeRef.current) return;
            history.candles = [...new Map([...history.candles, ...deduped].filter(candle => Number(candle.time) >= history.startEpoch).map(candle => [Number(candle.time), candle])).values()].sort((a, b) => Number(a.time) - Number(b.time));
            const oldest = deduped.length ? Number(deduped[0].time) : null;
            const canPageOlder = deduped.length >= 2000 && oldest !== null && oldest > history.startEpoch && (history.oldestFetchedEpoch === null || oldest < history.oldestFetchedEpoch);
            if (canPageOlder && ws.readyState === WebSocket.OPEN) {
              history.oldestFetchedEpoch = oldest;
              const reqId = ++candleRequestSerialRef.current;
              activeCandleRequestRef.current = reqId;
              ws.send(JSON.stringify({ ticks_history: history.symbol, end: String(oldest - 1), start: history.startEpoch, count: 5000, style: "candles", granularity: history.timeframe, adjust_start_time: 1, req_id: reqId }));
              return;
            }
            const currentTick = latestTickRef.current;
            const completeHistory = history.candles;
            if (currentTick && !completeHistory.length) {
              const bucket = Math.floor(currentTick.epoch / timeframeRef.current) * timeframeRef.current;
              completeHistory.push({ time: bucket as Candle["time"], open: currentTick.quote, high: currentTick.quote, low: currentTick.quote, close: currentTick.quote });
            } else if (currentTick && completeHistory.length) {
              const bucket = Math.floor(currentTick.epoch / timeframeRef.current) * timeframeRef.current;
              const lastCandle = completeHistory[completeHistory.length - 1];
              if (bucket === Number(lastCandle.time)) completeHistory[completeHistory.length - 1] = { ...lastCandle, high: Math.max(lastCandle.high, currentTick.quote), low: Math.min(lastCandle.low, currentTick.quote), close: currentTick.quote };
              else if (bucket > Number(lastCandle.time)) completeHistory.push({ time: bucket as Candle["time"], open: currentTick.quote, high: currentTick.quote, low: currentTick.quote, close: currentTick.quote });
            }
            setCandles(completeHistory);
            void persistCandles(history.symbol, history.timeframe, completeHistory);
            setCandlesLoading(false);
            setCandlesError(completeHistory.length ? "" : "Deriv returned no OHLC history for this symbol and timeframe.");
            return;
          }
          if (msg.msg_type === "active_symbols" && Array.isArray(msg.active_symbols)) {
            const actual = msg.active_symbols.flatMap((entry): Market[] => {
              if (!entry || typeof entry !== "object") return [];
              const row = entry as Record<string, unknown>;
              const symbolName = typeof row.underlying_symbol === "string" ? row.underlying_symbol : row.symbol;
              const marketName = typeof row.underlying_symbol_name === "string" ? row.underlying_symbol_name : row.display_name;
              if (typeof symbolName !== "string" || typeof marketName !== "string") return [];
              return [{ symbol: symbolName, displayName: marketName }];
            });
            const synthetic = (msg.active_symbols as Record<string, unknown>[]).filter(row => row.market === "synthetic_index").flatMap((row): Market[] => {
              const marketSymbol = typeof row.underlying_symbol === "string" ? row.underlying_symbol : row.symbol;
              const marketName = typeof row.underlying_symbol_name === "string" ? row.underlying_symbol_name : row.display_name;
              return typeof marketSymbol === "string" && typeof marketName === "string" ? [{ symbol: marketSymbol, displayName: marketName }] : [];
            });
            const available = synthetic.length ? synthetic : actual;
            marketsRef.current = available;
            setMarkets(available);
            if (!symbolRef.current && settingsReadyRef.current && available.length) setSymbol(available.find(item => item.symbol === preferredMarketRef.current)?.symbol ?? available[0].symbol);
          }
          if (msg.msg_type === "tick" && msg.tick && typeof msg.tick === "object") {
            const tick = msg.tick as Record<string, unknown>;
            if (typeof tick.quote !== "number" || typeof tick.epoch !== "number") return;
            if (typeof tick.symbol === "string" && tick.symbol !== symbolRef.current) return;
            const subscription = msg.subscription as { id?: unknown } | undefined;
            if (typeof subscription?.id === "string") subscriptionRef.current = subscription.id;
            const point = { quote: tick.quote, epoch: tick.epoch };
            latestTickRef.current = point;
            setCandles(previous => {
              const bucket = Math.floor(point.epoch / timeframeRef.current) * timeframeRef.current;
              if (!previous.length) return [{ time: bucket as Candle["time"], open: point.quote, high: point.quote, low: point.quote, close: point.quote }];
              const lastCandle = previous[previous.length - 1];
              const lastTime = Number(lastCandle.time);
              if (bucket < lastTime) return previous;
              if (bucket === lastTime) {
                const updated = { ...lastCandle, high: Math.max(lastCandle.high, point.quote), low: Math.min(lastCandle.low, point.quote), close: point.quote };
                return [...previous.slice(0, -1), updated];
              }
              return [...previous, { time: bucket as Candle["time"], open: point.quote, high: point.quote, low: point.quote, close: point.quote }];
            });
            const nextWindow = [...tickWindowRef.current.slice(-119), point];
            tickWindowRef.current = nextWindow;
            tickSerialRef.current += 1;
            pendingTicksRef.current.push({ ...point, symbol: symbolRef.current });
            if (pendingTicksRef.current.length >= 50) void flushMarketHistory();
            setTicks(nextWindow);
            if (nextWindow.length >= 40 && tickSerialRef.current % 10 === 0) void evaluateWindow(symbolRef.current, marketNameRef.current || symbolRef.current, nextWindow);
          }
        } catch { setError("Received an unreadable response from Deriv market data."); }
      };
      ws.onerror = () => setError("Deriv market-data connection encountered an error.");
      ws.onclose = () => {
        clearTimeout(connectTimer);
        clearInterval(heartbeatTimer);
        setStatus("disconnected");
        if (manualCloseRef.current) return;
        const delay = Math.min(1000 * 2 ** retryRef.current, 30000);
        retryRef.current = Math.min(retryRef.current + 1, 5);
        retryTimer = setTimeout(connect, delay);
      };
    };
    connect();
    return () => { manualCloseRef.current = true; clearTimeout(retryTimer); clearTimeout(connectTimer); clearInterval(heartbeatTimer); wsRef.current?.close(); };
  }, [evaluateWindow, flushMarketHistory]);

  useEffect(() => {
    if (!symbol || status !== "connected" || wsRef.current?.readyState !== WebSocket.OPEN) return;
    setCandles([]);
    setCandlesLoading(true);
    setCandlesError("");
    const startEpoch = Math.floor((Math.floor(Date.now() / 1000) - 7 * 86400) / timeframe) * timeframe;
    candleHistoryRef.current = { symbol, timeframe, startEpoch, candles: [], oldestFetchedEpoch: null };
    const reqId = ++candleRequestSerialRef.current;
    activeCandleRequestRef.current = reqId;
    wsRef.current.send(JSON.stringify({ ticks_history: symbol, end: "latest", start: startEpoch, count: 5000, style: "candles", granularity: timeframe, adjust_start_time: 1, req_id: reqId }));
  }, [symbol, timeframe, status]);

  useEffect(() => {
    if (status === "connected" && wsRef.current?.readyState === WebSocket.OPEN) {
      if (subscriptionRef.current) wsRef.current.send(JSON.stringify({ forget: subscriptionRef.current, req_id: Date.now() % 1000000 }));
      subscriptionRef.current = null;
      if (symbol) wsRef.current.send(JSON.stringify({ ticks: symbol, subscribe: 1, req_id: Date.now() % 1000000 }));
    }
  }, [symbol, status]);

  const currentAnalysis = useMemo(() => analyzeMarketData({ ticks, candles: candles.map(c => ({ epoch: Number(c.time), open: c.open, high: c.high, low: c.low, close: c.close })), historicalTicks }), [ticks, candles, historicalTicks]);
  const last = ticks.at(-1);
  const first = ticks[0];
  const change = first && last ? ((last.quote / first.quote) - 1) * 100 : null;
  const picked = markets.find(m => m.symbol === symbol);
  const chartSignals: ChartSignal[] = signals.map(signal => ({ id: signal.id, direction: signal.direction, evaluated_at: signal.evaluated_at }));
  const demoAccounts = accounts.filter(account => (String(account.account_type ?? account.type ?? "").toLowerCase() === "demo" || account.is_virtual === true) && typeof account.account_id === "string");
  const settledDemoTrades = demoTrades.filter(trade => ["won", "lost", "sold"].includes(trade.status) && trade.profit_loss !== null);
  const demoNetProfit = settledDemoTrades.reduce((total, trade) => total + Number(trade.profit_loss ?? 0), 0);
  const demoWins = settledDemoTrades.filter(trade => trade.status === "won").length;

  return <main className="terminal-shell"><aside className="terminal-sidebar"><Link href="/dashboard" className="terminal-brand"><span className="brand-emblem"><BrandMark/></span><b>PURINE <span>AI TRADER</span><small>THINK. ANALYSE. TRADE.</small></b></Link><div className="terminal-nav-label">WORKSPACE</div><Link href="/dashboard" className="terminal-nav active"><LineChart size={16}/> Dashboard</Link><Link href="/settings" className="terminal-nav"><Settings2 size={16}/> Profile &amp; settings</Link><div className="terminal-nav-label market-nav-label">ACCOUNT</div><div className="terminal-side-status"><i className={accountStatus}/><span>{accountStatus === "connected" ? "Deriv account linked" : accountStatus === "error" ? "Account unavailable" : "Deriv not linked"}</span></div><div className="terminal-sidebar-bottom"><div><CircleHelp size={15}/> Demo execution · Live locked</div><form action={signOutAction}><button><LogOut size={15}/> Sign out</button></form></div></aside>
    <section className="terminal-main"><header className="terminal-header"><div><span className="terminal-breadcrumb">PERSONAL WORKSPACE</span><h1>AI Market Dashboard</h1></div><div className="terminal-user"><span>{userLabel}</span><span className="terminal-user-avatar">{userLabel.slice(0,1).toUpperCase()}</span></div></header>
      <div className="terminal-content">{derivConnected && <div className="terminal-success-notice">Deriv returned to the app. Checking the authorized account now…</div>}<div className="terminal-callout"><ShieldCheck size={17}/><span>Broker trades are recorded only after Deriv confirms a purchase <small>AI signals and proposals are not trades. Live execution is locked.</small></span></div>
        <section className="terminal-market-bar"><div><label>MARKET</label><select value={symbol} onChange={e => { void flushMarketHistory(); setSymbol(e.target.value); }} disabled={!markets.length}>{markets.length ? markets.map(m => <option key={m.symbol} value={m.symbol}>{m.displayName} · {m.symbol}</option>) : <option value="">Loading official market list…</option>}</select></div><div className={`deriv-live-status ${status}`}><i/>{status === "connected" ? "LIVE DATA CONNECTED" : status === "connecting" ? "CONNECTING TO DERIV" : "RECONNECTING"}</div><div className="terminal-market-code">{picked?.symbol ?? "—"}</div></section>
        {error && <div className="terminal-error">{error}</div>}
        <div className="terminal-stats"><div><label>LIVE PRICE</label><strong>{last ? last.quote.toLocaleString(undefined, { maximumFractionDigits: 8 }) : "—"}</strong><small>{last ? "Latest Deriv tick" : "Waiting for first live tick"}</small></div><div><label>SESSION MOVEMENT</label><strong className={change === null ? "" : change >= 0 ? "up" : "down"}>{change === null ? "—" : `${change >= 0 ? "+" : ""}${change.toFixed(4)}%`}</strong><small>Since this subscription began</small></div><div><label>LIVE TICKS</label><strong>{ticks.length}</strong><small>Current connection sample</small></div><div><label>MARKET CONNECTION</label><strong className="connection-word">{status === "connected" ? <><Wifi size={15}/> Connected</> : <><WifiOff size={15}/> {status === "connecting" ? "Connecting" : "Retrying"}</>}</strong><small>Official Deriv public stream</small></div></div>
        <div className="terminal-columns"><section className="terminal-panel price-panel"><div className="terminal-panel-head"><div><h2>Live market chart</h2><p>{picked?.displayName ?? "Market"} · live Deriv OHLC</p></div><span className="price-feed-badge"><i/> {status === "connected" ? "LIVE" : "RECONNECTING"}</span></div><DerivCandlestickChart symbol={symbol || "market"} timeframe={timeframe} onTimeframeChange={setTimeframe} candles={candles} currentPrice={status === "connected" ? last?.quote ?? null : null} signals={chartSignals} demoTrades={demoTrades.filter(trade => trade.market_symbol === symbol).map(trade => ({ id: trade.id, contract_id: trade.contract_id, market_symbol: trade.market_symbol, direction: trade.direction, status: trade.status, opened_at: trade.opened_at, closed_at: trade.closed_at }))} loading={candlesLoading} error={candlesError} analysis={{ direction: currentAnalysis.direction, risk: currentAnalysis.risk, trendBps: currentAnalysis.trendBps, momentumBps: currentAnalysis.momentumBps, support: currentAnalysis.support, resistance: currentAnalysis.resistance }}/><div className="chart-time-foot"><span>Latest quote <b>{last ? last.quote : "—"}</b></span><span>{last ? new Date(last.epoch * 1000).toLocaleTimeString() : "Awaiting tick"}</span></div></section>
          <section className="terminal-panel account-panel"><div className="terminal-panel-head"><div><h2>Deriv account</h2><p>OAuth authorized account details</p></div><div className={`account-dot ${accountStatus}`}/></div>{accountStatus === "connected" && accounts.length ? <div className="account-list">{accounts.map((account, i) => { const kind = String(account.account_type ?? account.type ?? "").toLowerCase(); const isDemo = kind === "demo" || account.is_virtual === true; const mode = isDemo ? "DEMO" : kind === "real" ? "LIVE" : "MODE UNVERIFIED"; return <div className="account-item" key={String(account.account_id ?? account.loginid ?? i)}><div className="account-initial">D</div><div><b>{String(account.account_name ?? account.loginid ?? account.account_id ?? `Account ${i + 1}`)}</b><span>{mode} {typeof account.currency === "string" ? `· ${account.currency}` : ""} {typeof account.balance === "number" ? `· Balance ${account.balance.toLocaleString()}` : "· Balance unavailable"}</span></div><i>{mode}</i></div>; })}</div> : <div className="account-empty"><div className="account-empty-icon"><Radio size={19}/></div><b>{accountStatus === "checking" ? "Checking authorization" : accountStatus === "error" ? "Account details unavailable" : accountStatus === "connected" ? "No Options accounts returned" : "Connect your Deriv account"}</b><span>{accountStatus === "error" ? "Check your app registration and permissions." : accountStatus === "connected" ? "Deriv authorized this app, but did not return an Options account." : "Authorize securely with Deriv to view your account information."}</span>{accountStatus !== "connected" && <a href="/api/deriv/oauth/start" className="connect-deriv-button">Connect Deriv securely</a>}</div>}{accountStatus === "connected" && <button className="disconnect-deriv" onClick={async () => { await fetch("/api/deriv/disconnect", { method: "POST" }); setAccounts([]); setAccountStatus("disconnected"); }}>Disconnect Deriv</button>}<div className="account-security"><ShieldCheck size={14}/> OAuth token is encrypted server-side. Real account orders are disabled.</div></section></div>
        <div className="terminal-columns lower-terminal">
          <section className="terminal-panel intelligence-panel">
            <div className="terminal-panel-head"><div><h2>Live analysis</h2><p>Deterministic price rules · updates with observed ticks</p></div><span className="unavailable-badge">UNCALIBRATED</span></div>
            <div className={`signal-direction ${currentAnalysis.direction.toLowerCase()}`}><b>{currentAnalysis.direction}</b><span>{ticks.length < 40 ? `${ticks.length} / 40 ticks · gathering evidence` : currentAnalysis.risk === "unassessed" ? "Risk not assessed" : `Risk: ${currentAnalysis.risk}`}</span></div>
            <p className="signal-footnote">{currentAnalysis.explanation}</p>
            <div className="analysis-readouts"><div><span>Rule score</span><b>{ticks.length >= 40 ? `${currentAnalysis.evidenceScore} / 90` : "—"}</b><small>Uncalibrated, not probability</small></div><div><span>20-tick trend</span><b>{currentAnalysis.trendBps === null ? "—" : `${currentAnalysis.trendBps.toFixed(2)} bps`}</b><small>Observed movement</small></div><div><span>5-tick momentum</span><b>{currentAnalysis.momentumBps === null ? "—" : `${currentAnalysis.momentumBps.toFixed(2)} bps`}</b><small>Observed movement</small></div><div><span>Volatility</span><b>{currentAnalysis.volatilityBps === null ? "—" : `${currentAnalysis.volatilityBps.toFixed(2)} bps`}</b><small>Recent return deviation</small></div><div><span>40-tick support</span><b>{currentAnalysis.support ?? "—"}</b><small>Observed minimum</small></div><div><span>40-tick resistance</span><b>{currentAnalysis.resistance ?? "—"}</b><small>Observed maximum</small></div></div>
            <div className="analysis-readouts"><div><span>EMA 9 / 21</span><b>{currentAnalysis.emaFast === null || currentAnalysis.emaSlow === null ? "—" : currentAnalysis.emaFast > currentAnalysis.emaSlow ? "9 above 21" : "9 below 21"}</b><small>Actual chart candles</small></div><div><span>RSI 14</span><b>{currentAnalysis.rsi14 === null ? "—" : currentAnalysis.rsi14.toFixed(1)}</b><small>Actual candle closes</small></div><div><span>ATR %</span><b>{currentAnalysis.atrPct === null ? "—" : `${currentAnalysis.atrPct.toFixed(3)}%`}</b><small>14-candle true range</small></div><div><span>Structure</span><b>{currentAnalysis.structure}</b><small>{currentAnalysis.candleCount} candles loaded</small></div></div>
            {currentAnalysis.evidence.length > 0 && <div className="analysis-evidence"><b>Supporting evidence</b>{currentAnalysis.evidence.slice(0, 4).map(item => <span key={item}>{item}</span>)}</div>}
            {currentAnalysis.rejectionReasons.length > 0 && <div className="analysis-rejections"><b>Why a trade may be rejected</b>{currentAnalysis.rejectionReasons.map(item => <span key={item}>{item}</span>)}</div>}
            {currentAnalysis.invalidation.length > 0 && ticks.length >= 40 && <div className="analysis-rejections"><b>Signal invalidation conditions</b>{currentAnalysis.invalidation.map(item => <span key={item}>{item}</span>)}</div>}
            {analysisError && <div className="analysis-save-error">{analysisError}</div>}
            <div className="signal-footnote">Rule score is not calibrated statistical confidence. Directional outcomes are measured over 10 subsequent observed ticks; they are not returns or trade profits.</div>
          </section>
          <section className="terminal-panel history-panel"><div className="terminal-panel-head"><div><h2>Signal history</h2><p>{picked?.displayName ?? "Selected market"} · recent evaluations</p></div><Clock3 size={16}/></div>
            <div className="accuracy-card"><div><span>Directional hit rate</span><b>{performance.directionalHitRate === null ? "—" : `${(performance.directionalHitRate * 100).toFixed(1)}%`}</b></div><small>{performance.correctDirectionalSignals} correct of {performance.resolvedDirectionalSignals} resolved RISE/FALL signals · excludes WAIT</small></div>
            {signals.length ? <div className="signal-history-list">{signals.slice(0, 7).map(signal => <div className="signal-history-row" key={signal.id}><span className={`history-direction ${signal.direction.toLowerCase()}`}>{signal.direction}</span><time>{new Date(signal.evaluated_at).toLocaleTimeString()}</time><span>{signal.outcome === "win" ? "Direction matched" : signal.outcome === "loss" ? "Direction missed" : signal.outcome === "neutral" ? "Neutral" : "Pending"}</span><span>Signal only · no order</span></div>)}</div> : <div className="history-empty">Signals will be recorded after 40 ticks are analyzed.</div>}
            {riskEvents.length > 0 && <div className="risk-event-list"><b>Recent market alerts</b>{riskEvents.slice(0, 3).map(event => <div key={event.id}><span className={event.severity}>{event.severity.toUpperCase()}</span><small>{event.event_type === "tick_return_outlier" ? `Unusual tick return · z=${String(event.details.anomaly_z ?? "—")}` : `Volatility expansion · ${String(event.details.recent_to_baseline_ratio ?? "—")}× baseline`}</small></div>)}</div>}
            <div className="history-method">Only stored signals with a completed 10-tick outcome count toward directional hit rate. No simulated or unobserved performance is shown.</div>
          </section>
        </div>
        <section className="terminal-panel backtest-panel">
          <div className="terminal-panel-head"><div><h2>Deriv Demo execution</h2><p>Manual confirmation only · verified Demo account endpoint · no real account orders</p></div><button type="button" className="backtest-button" onClick={() => void toggleDemoStop()}>{demoRisk.emergency_stop ? "Enable Demo" : "Emergency STOP"}</button></div>
            <p className="backtest-disclaimer">A quote is not a trade. Review the broker proposal, then explicitly confirm each Demo purchase. Only a confirmed Deriv purchase creates an entry marker or counts as a contract. Keep this dashboard open to refresh contract status; no unattended worker is deployed. Live execution remains locked.</p>
          <form className="journal-form" onSubmit={saveDemoRisk}>
            <label>Maximum stake<input name="max_stake" type="number" min="0.35" step="0.01" defaultValue={demoRisk.max_stake} required/></label><label>Daily loss limit<input name="daily_loss_limit" type="number" min="0.35" step="0.01" defaultValue={demoRisk.daily_loss_limit} required/></label><label>Maximum drawdown<input name="max_drawdown" type="number" min="0.35" step="0.01" defaultValue={demoRisk.max_drawdown} required/></label><label>Loss streak limit<input name="max_consecutive_losses" type="number" min="1" max="20" defaultValue={demoRisk.max_consecutive_losses} required/></label><label>Open contract limit<input name="max_open_contracts" type="number" min="1" max="5" defaultValue={demoRisk.max_open_contracts} required/></label><label>Daily trade limit<input name="max_daily_trades" type="number" min="1" max="100" defaultValue={demoRisk.max_daily_trades} required/></label><label>Loss cooldown seconds<input name="cooldown_seconds" type="number" min="0" max="86400" defaultValue={demoRisk.cooldown_seconds} required/></label><button type="submit" className="backtest-button">Save Demo limits</button>
          </form>
          <label>Demo stake<input aria-label="Demo stake" type="number" min="0.35" step="0.01" value={demoStake} onChange={event => setDemoStake(event.target.value)}/></label>
          <label>Verified Deriv Demo account<select aria-label="Verified Deriv Demo account" value={selectedDemoAccountId} onChange={event => { setSelectedDemoAccountId(event.target.value); setDemoProposal(null); }}><option value="">Select a Demo account</option>{demoAccounts.map(account => <option key={String(account.account_id)} value={String(account.account_id)}>{String(account.account_name ?? account.loginid ?? account.account_id)} · {String(account.currency ?? "currency unavailable")} · balance {typeof account.balance === "number" ? account.balance.toLocaleString() : "unavailable"}</option>)}</select></label>
          {demoProposal && <div className="accuracy-card"><div><span>Deriv Demo proposal · expires {new Date(demoProposal.expiresAt).toLocaleTimeString()}</span><b>{demoProposal.direction} · {demoProposal.contractType}</b></div><small>Account {demoProposal.accountId} · {demoProposal.symbol} · stake {demoProposal.currency} {demoProposal.stake.toFixed(2)} · payout {demoProposal.currency} {demoProposal.payout.toFixed(2)} · {demoProposal.durationTicks} ticks</small><div className="journal-submit-row"><button type="button" className="backtest-button" disabled={demoBusy || Date.now() >= demoProposal.expiresAt} onClick={() => void confirmDemoPurchase()}>Confirm Demo purchase</button><button type="button" className="backtest-button" disabled={demoBusy} onClick={() => setDemoProposal(null)}>Cancel proposal</button></div></div>}
          <div className="accuracy-card"><div><span>Execution mode</span><b>{demoRisk.trading_enabled && !demoRisk.emergency_stop ? "DEMO ENABLED" : "STOPPED"}</b></div><small>Max stake {demoRisk.max_stake} · daily loss {demoRisk.daily_loss_limit} · max open {demoRisk.max_open_contracts} · max daily {demoRisk.max_daily_trades}</small></div>
          <div className="backtest-results"><div><span>Open Demo contracts</span><b>{demoTrades.filter(trade => trade.status === "open" && trade.contract_id !== null).length}</b><small>Confirmed Deriv purchases</small></div><div><span>Completed Demo contracts</span><b>{settledDemoTrades.length}</b><small>From the latest 100 saved contracts</small></div><div><span>Broker reported net P/L</span><b>{demoNetProfit.toFixed(2)}</b><small>Settled Demo results only</small></div><div><span>Directional contract wins</span><b>{demoWins}</b><small>{settledDemoTrades.length ? `${((demoWins / settledDemoTrades.length) * 100).toFixed(1)}% of settled` : "No settled Demo contracts"}</small></div></div>
          {demoError && <div className="analysis-save-error">{demoError}</div>}
          {signals.filter(item => item.direction !== "WAIT" && item.risk_level !== "high" && item.risk_level !== "unassessed" && Date.now() - new Date(item.evaluated_at).getTime() < 45000 && !demoTrades.some(trade => trade.signal_id === item.id)).slice(0, 3).map(item => <div className="signal-history-row" key={`demo-${item.id}`}><span>{item.direction} · {new Date(item.evaluated_at).toLocaleTimeString()}</span><button type="button" className="backtest-button" disabled={demoBusy || !selectedDemoAccountId || Boolean(demoProposal) || demoRisk.emergency_stop || !demoRisk.trading_enabled || status !== "connected" || accountStatus !== "connected"} onClick={() => void executeDemo(item.id)}>{demoBusy ? "Requesting proposal…" : `Request ${item.direction} proposal`}</button></div>)}
          <div className="signal-history-list">{demoTrades.slice(0, 10).map(trade => <div className="signal-history-row" key={trade.id}><span>{trade.direction} · {trade.market_symbol}</span><span>{trade.status.toUpperCase()} · {trade.currency} {trade.profit_loss == null ? `stake ${Number(trade.stake).toFixed(2)}` : Number(trade.profit_loss).toFixed(2)}</span>{trade.status === "open" && <button className="backtest-button" onClick={async () => { const response = await fetch(`/api/deriv/demo/trades/${trade.id}`, { cache: "no-store" }); if (response.ok) await loadDemo(); else setDemoError("Contract status could not be refreshed."); }}>Refresh status</button>}{trade.status === "purchase_unknown" && <button className="backtest-button" onClick={async () => { const response = await fetch(`/api/deriv/demo/trades/${trade.id}?reconcile=1`, { method: "POST", cache: "no-store" }); const result = await response.json() as { reconciled?: boolean }; await loadDemo(); setDemoError(result.reconciled ? "Purchase confirmed from Deriv statement and saved." : "Deriv could not confirm a unique matching purchase. Retry remains blocked; inspect Deriv Demo statement before taking action."); }}>Reconcile purchase</button>}</div>)}</div>
        </section>
        <section className="terminal-panel backtest-panel">
          <div className="terminal-panel-head"><div><h2>Historical tick benchmark</h2><p>Saved observations · chronological 70% training / 30% holdout</p></div><button className="backtest-button" onClick={() => void runBacktest()} disabled={backtestRunning || !symbol}>{backtestRunning ? "Evaluating…" : "Run benchmark"}</button></div>
          <p className="backtest-disclaimer">Compares three fixed rule variants on the training segment, then reports the selected variant on later unseen observations. This is directional analysis, not contract simulation or profitability evidence.</p>
          {backtestError && <div className="analysis-save-error">{backtestError}</div>}
          {backtest && <><div className="backtest-results"><div><span>Selected rule set</span><b>{backtest.selectedCandidate}</b></div><div><span>Training hit rate</span><b>{backtest.training.directionalHitRate === null ? "—" : `${(backtest.training.directionalHitRate * 100).toFixed(1)}%`}</b><small>{backtest.training.correctDirectional} / {backtest.training.resolvedDirectional} directional</small></div><div><span>Holdout hit rate</span><b>{backtest.holdout.directionalHitRate === null ? "—" : `${(backtest.holdout.directionalHitRate * 100).toFixed(1)}%`}</b><small>{backtest.holdout.correctDirectional} / {backtest.holdout.resolvedDirectional} directional</small></div><div><span>Source observations</span><b>{backtest.sampleCount.toLocaleString()}</b><small>Per-user stored Deriv ticks</small></div></div><div className="backtest-limitations">{backtest.limitations.map(item => <span key={item}>{item}</span>)}</div></>}
          {!backtest && !backtestError && <div className="backtest-empty">A backtest requires at least 250 saved live observations for this market. Keep the authenticated terminal open to collect them.</div>}
        </section>
        <div className="terminal-columns journal-terminal">
          <section className="terminal-panel journal-panel">
            <div className="terminal-panel-head"><div><h2>Trading journal</h2><p>Record your own analysis and manually placed trades</p></div><Clock3 size={16}/></div>
            <p className="journal-disclaimer">This journal records entries only. PURINE AI does not place trades or verify external trade results.</p>
            <form className="journal-form" onSubmit={submitJournal}>
              <label>Direction<select name="direction" defaultValue="WAIT"><option>WAIT</option><option>RISE</option><option>FALL</option></select></label>
              <label>Entry type<select name="hypothetical" defaultValue="true"><option value="true">Analysis note</option><option value="false">Manually placed trade</option></select></label>
              <label>Result<select name="result" defaultValue="unresolved"><option value="unresolved">Unresolved</option><option value="win">Win (self-reported)</option><option value="loss">Loss (self-reported)</option><option value="breakeven">Breakeven (self-reported)</option></select></label>
              <label>Related signal<select name="signalId" defaultValue=""><option value="">No linked signal</option>{signals.map(item => <option key={item.id} value={item.id}>{item.direction} · {new Date(item.evaluated_at).toLocaleString()}</option>)}</select></label>
              <label className="journal-notes-label">Notes<textarea name="notes" required minLength={1} maxLength={1000} placeholder="Record the reasoning, context, or outcome…"/></label>
              <div className="journal-submit-row"><span>Market: <b>{picked?.displayName ?? symbol}</b></span><button type="submit" disabled={journalSaving || !symbol}>{journalSaving ? "Saving…" : "Save journal entry"}</button></div>
              {journalError && <div className="analysis-save-error">{journalError}</div>}
            </form>
          </section>
          <section className="terminal-panel journal-history-panel">
            <div className="terminal-panel-head"><div><h2>Recent entries</h2><p>Private to your account · latest 50 for this market</p></div><span>{journal.length}</span></div>
            {journal.length ? <div className="journal-list">{journal.map(entry => <article className="journal-entry" key={entry.id}><div className="journal-entry-top"><span className={`history-direction ${entry.direction.toLowerCase()}`}>{entry.direction}</span><span className="journal-entry-kind">{entry.hypothetical ? "Analysis note" : "Manual trade · self-reported"}</span><time>{new Date(entry.created_at).toLocaleString()}</time></div><p>{entry.notes}</p><small>Result: {entry.result === "unresolved" ? "Unresolved" : `${entry.result} · self-reported`}</small></article>)}</div> : <div className="history-empty">Your saved notes and self-reported trades will appear here.</div>}
          </section>
        </div>
        <footer className="terminal-footer"><span><i/> Data: Deriv public WebSocket</span><span><ShieldCheck size={13}/> Manual approval required · No automated trading</span></footer>
      </div>
    </section></main>;
}
