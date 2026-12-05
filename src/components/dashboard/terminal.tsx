"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { BrandMark } from "@/components/brand/brand-mark";
import { Activity, BrainCircuit, CircleHelp, Clock3, FileClock, Home, LineChart, LogOut, Radio, Settings2, ShieldCheck, Wifi, WifiOff, BriefcaseBusiness, UserRound, MonitorUp, MonitorOff } from "lucide-react";
import { analyzeMarketData } from "@/lib/analysis/engine";
import { DerivCandlestickChart, type Candle, type CandleTimeframe, type ChartSignal } from "@/components/dashboard/deriv-candlestick-chart";

type Market = { symbol: string; displayName: string };
type Tick = { quote: number; epoch: number };
type CandleHistoryRequest = { symbol: string; timeframe: CandleTimeframe; startEpoch: number; candles: Candle[]; oldestFetchedEpoch: number | null };
type Props = { userLabel: string; signOutAction: () => Promise<void>; derivError?: string; derivConnected?: boolean; pageMode?: "dashboard" | "trade" };
type StoredSignal = { id: string; market_name: string; direction: "RISE" | "FALL" | "WAIT"; evaluated_at: string; evidence_score: number; outcome: "win" | "loss" | "neutral" | null; risk_level: string };
type RiskEvent = { id: string; severity: string; event_type: string; created_at: string; details: Record<string, unknown> };
type JournalEntry = { id: string; market_symbol: string; direction: "RISE" | "FALL" | "WAIT"; notes: string; hypothetical: boolean; result: "win" | "loss" | "breakeven" | "unresolved"; created_at: string };
type Performance = { resolvedDirectionalSignals: number; correctDirectionalSignals: number; directionalHitRate: number | null };
type BacktestSummary = { totalSignals: number; resolvedDirectional: number; correctDirectional: number; directionalHitRate: number | null; coveragePct: number; maxConsecutiveLosses: number };
type BacktestReport = { strategyVersion: string; selectedCandidate: string; sampleCount: number; training: BacktestSummary; holdout: BacktestSummary; limitations: string[] };
type DemoRisk = { trading_enabled: boolean; emergency_stop: boolean; max_stake: number; daily_loss_limit: number; max_drawdown: number; max_consecutive_losses: number; max_open_contracts: number; max_daily_trades: number; cooldown_seconds: number };
type DemoTrade = { id: string; signal_id: string; account_id: string; market_symbol: string; direction: "RISE" | "FALL"; currency: string; duration_ticks: number | null; duration_value: number | null; duration_unit: "s" | "m" | null; stake: number; offered_payout?: number | null; profit_loss: number | null; status: string; created_at: string; opened_at: string | null; closed_at: string | null; contract_id: number | null };
type DemoPerformance = { account_id: string; currency: string; open_contracts: number; unresolved_purchases: number; completed_contracts: number; winning_contracts: number; losing_contracts: number; breakeven_contracts: number; actual_stake_total: number; realized_payout_total: number; realized_profit_loss: number };
type DemoProposal = { tradeId: string; signalId: string; accountId: string; symbol: string; direction: "RISE" | "FALL"; contractType: "CALL" | "PUT"; currency: string; stake: number; payout: number; durationMinutes: number; expiresAt: number };
type VisualResult = { observedAt: string; status: "VERIFIED" | "DISAGREEMENT" | "UNKNOWN" | "NOT_SHARED"; context: { symbol: string; timeframeSeconds: number; stake: number; currency: string; durationMinutes: number; accountMode: "DEMO" }; visual: { platform: string | null; chartVisible: boolean; marketSymbol: string | null; timeframeSeconds: number | null; visiblePrice: number | null; visibleStake: number | null; visibleCurrency: string | null; accountMode: "DEMO" | "LIVE" | "UNKNOWN"; chartTrend: "UP" | "DOWN" | "SIDEWAYS" | "UNCLEAR"; candlePattern: string | null; support: number | null; resistance: number | null; breakout: string | null; reversal: string | null; indicators: string[]; visibleOpenContract: string | null; confidence: number; uncertainty: string }; direction: "RISE" | "FALL" | "WAIT"; decision: { direction: "RISE" | "FALL" | "WAIT"; explanation: string }; explanation: string; mismatches: string[]; apiVerification: "VERIFIED" | "DISAGREEMENT" | "UNKNOWN" | "NOT_SHARED"; visualVerification: "VERIFIED" | "DISAGREEMENT" | "UNKNOWN" | "NOT_SHARED"; overallVerification: "VERIFIED" | "DISAGREEMENT" | "UNKNOWN" | "NOT_SHARED"; api: { symbol: string; timeframeSeconds: number; latestPrice: number | null; latestTickEpoch: number | null; candleCount: number } | null; analysis: { direction: "RISE" | "FALL" | "WAIT"; risk: string; evidence: string[]; rejectionReasons: string[] }; executionAllowed: false };

function records(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter((v): v is Record<string, unknown> => Boolean(v) && typeof v === "object");
  if (value && typeof value === "object") {
    for (const item of Object.values(value as Record<string, unknown>)) if (Array.isArray(item)) return item.filter((v): v is Record<string, unknown> => Boolean(v) && typeof v === "object");
    return [value as Record<string, unknown>];
  }
  return [];
}

export function DashboardTerminal({ userLabel, signOutAction, derivError, derivConnected, pageMode = "dashboard" }: Props) {
  const [status, setStatus] = useState<"connecting" | "connected" | "disconnected">("connecting");
  const [markets, setMarkets] = useState<Market[]>([]);
  const [symbol, setSymbol] = useState("");
  const [ticks, setTicks] = useState<Tick[]>([]);
  const [historicalTicks, setHistoricalTicks] = useState<Tick[]>([]);
  const [timeframe, setTimeframe] = useState<CandleTimeframe>(60);
  const [candles, setCandles] = useState<Candle[]>([]);
  const [candlesLoading, setCandlesLoading] = useState(false);
  const [candlesError, setCandlesError] = useState("");
  const [candlesReadyKey, setCandlesReadyKey] = useState("");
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
  const [screenShareActive, setScreenShareActive] = useState(false);
  const [screenShareError, setScreenShareError] = useState("");
  const [visualBusy, setVisualBusy] = useState(false);
  const [visualResult, setVisualResult] = useState<VisualResult | null>(null);
  const [demoRisk, setDemoRisk] = useState<DemoRisk>({ trading_enabled: false, emergency_stop: true, max_stake: 2, daily_loss_limit: 20, max_drawdown: 50, max_consecutive_losses: 3, max_open_contracts: 1, max_daily_trades: 10, cooldown_seconds: 300 });
  const [demoTrades, setDemoTrades] = useState<DemoTrade[]>([]);
  const [demoPerformance, setDemoPerformance] = useState<DemoPerformance[]>([]);
  const [demoStake, setDemoStake] = useState("1");
  const [contractDurationMinutes, setContractDurationMinutes] = useState(1);
  const [selectedDemoAccountId, setSelectedDemoAccountId] = useState("");
  const [demoProposal, setDemoProposal] = useState<DemoProposal | null>(null);
  const [demoError, setDemoError] = useState("");
  const [demoBusy, setDemoBusy] = useState(false);
  const [automationActive, setAutomationActive] = useState(false);
  const [automationStatus, setAutomationStatus] = useState("STOPPED · DEMO ONLY");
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
  const candleRequestTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const candleHistoryRef = useRef<CandleHistoryRequest | null>(null);
  const candlesRef = useRef<Candle[]>([]);
  const latestTickRef = useRef<Tick | null>(null);
  const automationDecisionRef = useRef<"RISE" | "FALL" | "WAIT">("WAIT");
  const selectedStakeRef = useRef("1");
  const selectedCurrencyRef = useRef("");
  const contractDurationMinutesRef = useRef(1);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const screenRequestRef = useRef<AbortController | null>(null);
  const visualBusyRef = useRef(false);
  const automationActiveRef = useRef(false);
  const automationBusyRef = useRef(false);
  const runAutomatedDemoRef = useRef<(signalId: string, accountId: string) => Promise<void>>(async () => undefined);
  const automationContextRef = useRef({ symbol: "", accountId: "" });
  const automatedSignalsRef = useRef(new Set<string>());
  const armCandleRequestTimeout = useCallback((requestId: number) => {
    if (candleRequestTimeoutRef.current) clearTimeout(candleRequestTimeoutRef.current);
    candleRequestTimeoutRef.current = setTimeout(() => {
      if (activeCandleRequestRef.current !== requestId) return;
      const history = candleHistoryRef.current;
      const partial = history?.candles ?? [];
      setCandles(partial);
      setCandlesReadyKey(partial.length && history ? `${history.symbol}:${history.timeframe}` : "");
      setCandlesLoading(false);
      setCandlesError(partial.length ? "Deriv returned partial history; older bars timed out." : "Timed out waiting for Deriv historical candles.");
      candleRequestTimeoutRef.current = null;
    }, 15000);
  }, []);

  useEffect(() => { symbolRef.current = symbol; }, [symbol]);
  useEffect(() => { timeframeRef.current = timeframe; }, [timeframe]);
  useEffect(() => { candlesRef.current = candles; }, [candles]);
  useEffect(() => { selectedStakeRef.current = demoStake; }, [demoStake]);
  useEffect(() => { contractDurationMinutesRef.current = contractDurationMinutes; }, [contractDurationMinutes]);
  useEffect(() => { selectedCurrencyRef.current = String(accounts.find(account => String(account.account_id ?? "") === selectedDemoAccountId)?.currency ?? ""); }, [accounts, selectedDemoAccountId]);

  const stopScreenShare = useCallback(() => {
    if (screenTimerRef.current) clearTimeout(screenTimerRef.current);
    screenTimerRef.current = null;
    screenRequestRef.current?.abort();
    screenRequestRef.current = null;
    const stream = screenStreamRef.current;
    screenStreamRef.current = null;
    screenVideoRef.current?.pause();
    screenVideoRef.current = null;
    stream?.getTracks().forEach(track => track.stop());
    visualBusyRef.current = false;
    setVisualBusy(false);
    setScreenShareActive(false);
  }, []);

  const captureVisualFrame = useCallback(async () => {
    const stream = screenStreamRef.current;
    if (!stream || visualBusyRef.current) return;
    const video = screenVideoRef.current;
    const track = stream.getVideoTracks()[0];
    if (!video || !track || track.readyState !== "live" || !video.videoWidth || !video.videoHeight) {
      setScreenShareError("The shared screen is no longer available. Stop sharing and reconnect.");
      stopScreenShare();
      return;
    }
    visualBusyRef.current = true;
    setVisualBusy(true);
    const controller = new AbortController();
    screenRequestRef.current = controller;
    try {
      const scale = Math.min(1, 1100 / video.videoWidth, 850 / video.videoHeight);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Could not read the shared frame.");
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const image = canvas.toDataURL("image/jpeg", 0.62);
      const market = marketsRef.current.find(item => item.symbol === symbolRef.current);
      if (!market) throw new Error("Select a market before starting screen analysis.");
      const response = await fetch("/api/analysis/visual", {
        method: "POST", headers: { "content-type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ image, expectedSymbol: market.symbol, expectedMarketName: market.displayName, expectedTimeframe: timeframeRef.current, expectedStake: Number(selectedStakeRef.current), expectedCurrency: selectedCurrencyRef.current, expectedDurationMinutes: contractDurationMinutesRef.current, expectedAccountMode: "DEMO" }),
      });
      const result = await response.json() as VisualResult & { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Visual analysis is unavailable.");
      if (screenStreamRef.current === stream) { setVisualResult(result); setScreenShareError(""); }
    } catch (error) {
      if (!controller.signal.aborted && screenStreamRef.current === stream) setScreenShareError(error instanceof Error ? error.message : "Screen observation failed. The decision remains WAIT.");
    } finally {
      if (screenRequestRef.current === controller) {
        screenRequestRef.current = null;
        visualBusyRef.current = false;
        setVisualBusy(false);
      }
      if (screenStreamRef.current === stream) screenTimerRef.current = setTimeout(() => void captureVisualFrame(), 15_000);
    }
  }, [stopScreenShare]);

  const startScreenShare = useCallback(async () => {
    setScreenShareError("");
    setVisualResult(null);
    if (accountStatus !== "connected" || !selectedDemoAccountId) { setScreenShareError("Connect Deriv and select a verified Demo account before starting visual verification."); return; }
    if (!navigator.mediaDevices?.getDisplayMedia) { setScreenShareError("This browser does not support secure screen sharing."); return; }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 1, max: 2 } }, audio: false });
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      screenStreamRef.current = stream;
      screenVideoRef.current = video;
      stream.getVideoTracks()[0]?.addEventListener("ended", stopScreenShare, { once: true });
      await video.play();
      setScreenShareActive(true);
      screenTimerRef.current = setTimeout(() => void captureVisualFrame(), 800);
    } catch (error) {
      stopScreenShare();
      setScreenShareError(error instanceof Error && error.name === "NotAllowedError" ? "Screen permission was declined or cancelled." : "Could not start screen observation in this browser.");
    }
  }, [accountStatus, selectedDemoAccountId, captureVisualFrame, stopScreenShare]);

  useEffect(() => () => stopScreenShare(), [stopScreenShare]);
  useEffect(() => () => { automationActiveRef.current = false; }, []);

  const loadAccount = useCallback(async (accountId?: string) => {
    setAccountStatus("checking");
    try {
      const response = await fetch(`/api/deriv/account${accountId ? `?accountId=${encodeURIComponent(accountId)}` : ""}`, { cache: "no-store" });
      const data = await response.json() as { connected?: boolean; accounts?: unknown; error?: string; expired?: boolean };
      if (!response.ok || !data.connected) { setAccounts([]); setAccountStatus(data.error || data.expired ? "error" : "disconnected"); if (data.error) setError(data.error); else if (data.expired) setError("Your Deriv authorization expired. Reconnect to view account information."); return; }
      setAccounts(records(data.accounts)); setAccountStatus("connected");
    } catch { setAccountStatus("error"); setError("Could not check Deriv account authorization."); }
  }, []);

  useEffect(() => { void loadAccount(); }, [loadAccount]);

  const selectDemoAccount = (accountId: string) => {
    setSelectedDemoAccountId(accountId);
    if (automationActiveRef.current && automationContextRef.current.accountId !== accountId) {
      automationActiveRef.current = false;
      setAutomationActive(false);
      setAutomationStatus("STOPPED · DEMO ACCOUNT CHANGED");
    }
    setDemoProposal(null);
    if (accountId) void loadAccount(accountId);
  };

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
      const tradeData = await tradesResponse.json() as { trades?: DemoTrade[]; performance?: DemoPerformance[] };
      if (riskData.settings) setDemoRisk(riskData.settings);
      if (tradesResponse.ok) { setDemoTrades(tradeData.trades ?? []); setDemoPerformance((tradeData.performance ?? []).map(row => ({ ...row, open_contracts: Number(row.open_contracts), unresolved_purchases: Number(row.unresolved_purchases), completed_contracts: Number(row.completed_contracts), winning_contracts: Number(row.winning_contracts), losing_contracts: Number(row.losing_contracts), breakeven_contracts: Number(row.breakeven_contracts), actual_stake_total: Number(row.actual_stake_total), realized_payout_total: Number(row.realized_payout_total), realized_profit_loss: Number(row.realized_profit_loss) }))); }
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
    if (next.emergency_stop) { automationActiveRef.current = false; setAutomationActive(false); setAutomationStatus("STOPPED · DEMO EMERGENCY STOP"); }
    const response = await fetch("/api/deriv/demo/risk", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(next) });
    const result = await response.json() as { error?: string; settings?: DemoRisk };
    if (!response.ok) { setDemoError(result.error ?? "Demo stop could not be updated."); return; }
    setDemoRisk(result.settings ?? next); setDemoError("");
  };

  const runAutomatedDemo = async (signalId: string, accountId: string) => {
    if (automationBusyRef.current || !automationActiveRef.current) return;
    automationBusyRef.current = true;
    setDemoBusy(true);
    setAutomationStatus("VALIDATING SIGNAL · DEMO");
    try {
      const quoteResponse = await fetch("/api/deriv/demo/trades", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ intent: "quote", signalId, accountId, stake: Number(demoStake), durationMinutes: contractDurationMinutesRef.current }) });
      const quote = await quoteResponse.json() as { error?: string; tradeId?: string; direction?: "RISE" | "FALL"; contractType?: "CALL" | "PUT"; stake?: number; payout?: number; currency?: string; durationMinutes?: number };
      if (!quoteResponse.ok || !quote.tradeId || !quote.direction || !quote.contractType || !quote.stake || !quote.payout || !quote.currency || !quote.durationMinutes) {
        setDemoError(quote.error ?? "Automation did not receive a complete Deriv proposal.");
        setAutomationStatus("WAITING · NO VALID PROPOSAL");
        await loadDemo();
        return;
      }
      if (!automationActiveRef.current) { setAutomationStatus("STOPPED · PROPOSAL EXPIRES WITHOUT PURCHASE"); return; }
      if (!automationActiveRef.current) { setAutomationStatus("STOPPED · PROPOSAL EXPIRES WITHOUT PURCHASE"); return; }
      if (automationContextRef.current.symbol !== symbolRef.current || automationContextRef.current.accountId !== selectedDemoAccountId || quote.direction !== automationDecisionRef.current) { setAutomationStatus("WAIT · SIGNAL OR ACCOUNT CONTEXT CHANGED BEFORE PURCHASE"); return; }
      setAutomationStatus(`PURCHASING ${quote.direction} · DEMO`);
      const purchaseResponse = await fetch(`/api/deriv/demo/trades/${quote.tradeId}/purchase`, { method: "POST", headers: { "content-type": "application/json" }, cache: "no-store", body: JSON.stringify({}) });
      const purchase = await purchaseResponse.json() as { error?: string; contractId?: number };
      if (!purchaseResponse.ok) {
        setDemoError(purchase.error ?? "Automated Demo purchase was not confirmed. Check Deriv contract history.");
        setAutomationStatus("STOPPED · PURCHASE NOT CONFIRMED");
        automationActiveRef.current = false;
        setAutomationActive(false);
        await loadDemo();
        return;
      }
      setDemoError(purchase.contractId ? `Automation confirmed Demo contract #${purchase.contractId}.` : "Automation saved Deriv confirmation.");
      setAutomationStatus(`ACTIVE · LAST ${quote.direction} CONFIRMED`);
      await Promise.all([loadDemo(), loadAccount()]);
    } catch {
      setDemoError("Automated purchase response is uncertain. Automation stopped; reconcile the Deriv statement before retrying.");
      setAutomationStatus("STOPPED · RECONCILIATION REQUIRED");
      automationActiveRef.current = false;
      setAutomationActive(false);
      await loadDemo();
    } finally { automationBusyRef.current = false; setDemoBusy(false); }
  };

  const toggleAutomation = () => {
    if (automationActiveRef.current) {
      automationActiveRef.current = false;
      setAutomationActive(false);
      setAutomationStatus("STOPPED · DEMO ONLY");
      return;
    }
    const account = accounts.find(item => String(item.account_id ?? "") === selectedDemoAccountId && (String(item.account_type ?? item.type ?? "").toLowerCase() === "demo" || item.is_virtual === true));
    if (!account || accountStatus !== "connected" || status !== "connected" || !demoRisk.trading_enabled || demoRisk.emergency_stop) {
      setDemoError("Connect a verified Demo account, enable Demo risk settings, and verify the live market feed before arming automation.");
      return;
    }
    if (!window.confirm(`Arm Demo automation for ${String(account.account_name ?? account.loginid ?? account.account_id)}? Fresh matching signals may be purchased automatically up to your saved Demo risk limits, without a separate confirmation for each contract. This does not enable Live trading. Keep this page open; stopping automation will not cancel an already submitted Deriv purchase.`)) return;
    automatedSignalsRef.current.clear();
    automationContextRef.current = { symbol, accountId: selectedDemoAccountId };
    automationActiveRef.current = true;
    setAutomationActive(true);
    setAutomationStatus("ARMED · WATCHING VERIFIED SIGNALS · DEMO");
    setDemoError("");
  };

  const executeDemo = async (signalId: string) => {
    if (demoBusy) return;
    const demoAccount = accounts.find(account => String(account.account_id ?? "") === selectedDemoAccountId && (String(account.account_type ?? account.type ?? "").toLowerCase() === "demo" || account.is_virtual === true));
    if (!demoAccount) { setDemoError("No verified Demo Options account is available."); return; }
    setDemoBusy(true); setDemoError("");
    try {
      const response = await fetch("/api/deriv/demo/trades", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ intent: "quote", signalId, accountId: demoAccount.account_id, stake: Number(demoStake), durationMinutes: contractDurationMinutesRef.current }) });
      const result = await response.json() as { error?: string; tradeId?: string; direction?: "RISE" | "FALL"; contractType?: "CALL" | "PUT"; stake?: number; payout?: number; currency?: string; durationMinutes?: number };
      if (!response.ok) { setDemoError(result.error ?? "Demo order was rejected."); await loadDemo(); return; }
      if (!result.tradeId || !result.direction || !result.contractType || !result.stake || !result.payout || !result.currency || !result.durationMinutes) { setDemoError("Deriv proposal details were incomplete. No purchase was submitted."); return; }
      setDemoProposal({ tradeId: result.tradeId, signalId, accountId: demoAccount.account_id as string, symbol, direction: result.direction, contractType: result.contractType, currency: result.currency, stake: result.stake, payout: result.payout, durationMinutes: result.durationMinutes, expiresAt: Date.now() + 60_000 });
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
    setCandlesReadyKey("");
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
              if (candleRequestTimeoutRef.current) clearTimeout(candleRequestTimeoutRef.current);
              candleRequestTimeoutRef.current = null;
              setCandles(candleHistoryRef.current?.candles ?? []);
              const history = candleHistoryRef.current;
              setCandlesReadyKey(history?.candles.length && history ? `${history.symbol}:${history.timeframe}` : "");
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
              if (![time, open, high, low, close].every(Number.isFinite) || time <= 0 || open <= 0 || low <= 0 || high < Math.max(open, close, low) || low > Math.min(open, close, high)) return [];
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
              armCandleRequestTimeout(reqId);
              return;
            }
            if (candleRequestTimeoutRef.current) clearTimeout(candleRequestTimeoutRef.current);
            candleRequestTimeoutRef.current = null;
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
            setCandlesReadyKey(completeHistory.length ? `${history.symbol}:${history.timeframe}` : "");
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
        if (activeCandleRequestRef.current !== null && candleRequestTimeoutRef.current) {
          clearTimeout(candleRequestTimeoutRef.current);
          candleRequestTimeoutRef.current = null;
          const history = candleHistoryRef.current;
          const partial = history?.candles ?? [];
          setCandles(partial);
          setCandlesReadyKey(partial.length && history ? `${history.symbol}:${history.timeframe}` : "");
          setCandlesLoading(false);
          setCandlesError(partial.length ? "Deriv connection closed; showing partial candle history." : "Deriv disconnected while loading candle history.");
        }
        if (manualCloseRef.current) return;
        const delay = Math.min(1000 * 2 ** retryRef.current, 30000);
        retryRef.current = Math.min(retryRef.current + 1, 5);
        retryTimer = setTimeout(connect, delay);
      };
    };
    connect();
    return () => { manualCloseRef.current = true; clearTimeout(retryTimer); clearTimeout(connectTimer); clearInterval(heartbeatTimer); if (candleRequestTimeoutRef.current) clearTimeout(candleRequestTimeoutRef.current); candleRequestTimeoutRef.current = null; wsRef.current?.close(); };
  }, [evaluateWindow, flushMarketHistory, armCandleRequestTimeout]);

  useEffect(() => {
    if (!symbol || status !== "connected" || wsRef.current?.readyState !== WebSocket.OPEN) return;
    setCandles([]);
    setCandlesReadyKey("");
    setCandlesLoading(true);
    setCandlesError("");
    const startEpoch = Math.floor((Math.floor(Date.now() / 1000) - 7 * 86400) / timeframe) * timeframe;
    candleHistoryRef.current = { symbol, timeframe, startEpoch, candles: [], oldestFetchedEpoch: null };
    const reqId = ++candleRequestSerialRef.current;
    activeCandleRequestRef.current = reqId;
    wsRef.current.send(JSON.stringify({ ticks_history: symbol, end: "latest", start: startEpoch, count: 5000, style: "candles", granularity: timeframe, adjust_start_time: 1, req_id: reqId }));
    armCandleRequestTimeout(reqId);
  }, [symbol, timeframe, status, armCandleRequestTimeout]);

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
  const selectedDemoAccount = demoAccounts.find(account => account.account_id === selectedDemoAccountId);
  const selectedDemoPerformance = demoPerformance.find(row => row.account_id === selectedDemoAccountId) ?? (selectedDemoAccountId && selectedDemoAccount ? { account_id: selectedDemoAccountId, currency: String(selectedDemoAccount.currency ?? ""), open_contracts: 0, unresolved_purchases: 0, completed_contracts: 0, winning_contracts: 0, losing_contracts: 0, breakeven_contracts: 0, actual_stake_total: 0, realized_payout_total: 0, realized_profit_loss: 0 } : undefined);

  runAutomatedDemoRef.current = runAutomatedDemo;
  useEffect(() => {
    if (!automationActive || pageMode !== "trade") return;
    const context = automationContextRef.current;
    if (context.symbol !== symbol || context.accountId !== selectedDemoAccountId || !demoRisk.trading_enabled || demoRisk.emergency_stop || status !== "connected" || accountStatus !== "connected") {
      automationActiveRef.current = false;
      setAutomationActive(false);
      setAutomationStatus("STOPPED · MARKET, ACCOUNT, OR RISK CONTEXT CHANGED");
      return;
    }
    const account = demoAccounts.find(item => String(item.account_id ?? "") === selectedDemoAccountId);
    if (!account) {
      automationActiveRef.current = false;
      setAutomationActive(false);
      setAutomationStatus("STOPPED · DEMO ACCOUNT NO LONGER VERIFIED");
      return;
    }
    const resultContextMatches = visualResult?.context.symbol === symbol && visualResult.context.timeframeSeconds === timeframe && Math.abs(visualResult.context.stake - Number(demoStake)) <= 0.001 && visualResult.context.currency.toUpperCase() === String(account.currency ?? "").toUpperCase() && visualResult.context.durationMinutes === contractDurationMinutesRef.current;
    const freshSharedDecision = screenShareActive && resultContextMatches && visualResult && Date.now() - new Date(visualResult.observedAt).getTime() < 40_000 ? visualResult.decision.direction : "WAIT";
    const decision = screenShareActive ? freshSharedDecision : currentAnalysis.direction;
    const signal = signals.find(item => item.market_name === markets.find(market => market.symbol === symbol)?.displayName && item.direction === decision && item.direction !== "WAIT" && !["high", "unassessed"].includes(item.risk_level) && !item.outcome && Date.now() - new Date(item.evaluated_at).getTime() < 45_000 && !demoTrades.some(trade => trade.signal_id === item.id));
    if (signal && !automatedSignalsRef.current.has(signal.id) && !automationBusyRef.current) {
      automatedSignalsRef.current.add(signal.id);
      void runAutomatedDemoRef.current(signal.id, selectedDemoAccountId);
    }
  }, [automationActive, pageMode, symbol, selectedDemoAccountId, demoRisk, status, accountStatus, demoAccounts, visualResult, timeframe, demoStake, screenShareActive, currentAnalysis.direction, signals, demoTrades, markets]);

  useEffect(() => {
    if (pageMode === "trade") return;
    automationActiveRef.current = false;
    setAutomationActive(false);
  }, [pageMode]);

  if (pageMode === "trade") {
    const currentCurrency = String(selectedDemoAccount?.currency ?? "").toUpperCase();
    const visualContextMatches = visualResult?.context.symbol === symbol && visualResult.context.timeframeSeconds === timeframe && Math.abs(visualResult.context.stake - Number(demoStake)) <= 0.001 && visualResult.context.currency.toUpperCase() === currentCurrency && visualResult.context.durationMinutes === contractDurationMinutes && Boolean(selectedDemoAccount);
    const freshVisualResult = visualContextMatches && visualResult && Date.now() - new Date(visualResult.observedAt).getTime() < 40_000 ? visualResult : null;
    const tradeDecision = screenShareActive ? freshVisualResult?.decision.direction ?? "WAIT" : currentAnalysis.direction;
    automationDecisionRef.current = tradeDecision;
    const tradeExplanation = screenShareActive ? freshVisualResult?.decision.explanation ?? "WAIT. Waiting for a fresh, verified screen observation." : currentAnalysis.explanation;
    const matchingSignal = signals.find(item => item.market_name === picked?.displayName && item.direction === tradeDecision && item.direction !== "WAIT" && !["high", "unassessed"].includes(item.risk_level) && !item.outcome && Date.now() - new Date(item.evaluated_at).getTime() < 45000 && !demoTrades.some(trade => trade.signal_id === item.id));
    const tradingReady = Boolean(matchingSignal && selectedDemoAccount && demoRisk.trading_enabled && !demoRisk.emergency_stop && status === "connected" && accountStatus === "connected" && !demoProposal && !demoBusy);
    return <main className="terminal-shell trade-shell"><aside className="terminal-sidebar trade-sidebar"><Link href="/dashboard" className="terminal-brand"><span className="brand-emblem"><BrandMark/></span><b>PURINE <span>AI TRADER</span><small>THINK. ANALYSE. TRADE.</small></b></Link><nav className="trade-nav" aria-label="Main navigation"><Link href="/dashboard" className="terminal-nav"><Home size={16}/> Home</Link><Link href="/trade" className="terminal-nav active"><LineChart size={16}/> Trade</Link><a href="#positions" className="terminal-nav"><BriefcaseBusiness size={16}/> Positions</a><Link href="/dashboard#reports" className="terminal-nav"><FileClock size={16}/> Reports</Link><a href="#ai-status" className="terminal-nav"><BrainCircuit size={16}/> AI Intelligence</a><Link href="/settings" className="terminal-nav"><Settings2 size={16}/> Settings</Link><Link href="/settings" className="terminal-nav"><UserRound size={16}/> Profile</Link></nav><div className="terminal-sidebar-bottom"><div><CircleHelp size={15}/> Demo execution · Live locked</div><form action={signOutAction}><button><LogOut size={15}/> Sign out</button></form></div></aside>
      <section className="terminal-main trade-main"><header className="terminal-header trade-header"><div className="trade-header-market"><span className="terminal-breadcrumb">SELECT MARKET</span><div className="trade-market-select"><select aria-label="Selected market" value={symbol} onChange={event => { const nextSymbol = event.target.value; if (automationActiveRef.current && automationContextRef.current.symbol !== nextSymbol) { automationActiveRef.current = false; setAutomationActive(false); setAutomationStatus("STOPPED - MARKET CHANGED"); } symbolRef.current = nextSymbol; void flushMarketHistory(); setCandlesReadyKey(""); setCandlesLoading(true); setSymbol(nextSymbol); }} disabled={!markets.length}>{markets.map(market => <option key={market.symbol} value={market.symbol}>{market.displayName} · {market.symbol}</option>)}</select></div></div><div className="trade-account-summary"><span className="trade-mode-pill">DEMO</span><div><select aria-label="Verified Demo account" value={selectedDemoAccountId} onChange={event => { selectDemoAccount(event.target.value); }}><option value="">Select Demo account</option>{demoAccounts.map(account => <option key={String(account.account_id)} value={String(account.account_id)}>{String(account.account_name ?? account.loginid ?? account.account_id)}</option>)}</select><span>{selectedDemoAccount ? `${String(selectedDemoAccount.currency ?? "Currency unavailable")} · ${typeof selectedDemoAccount.balance === "number" ? `Balance ${selectedDemoAccount.balance.toLocaleString()}` : "Balance unavailable"}` : accountStatus === "connected" ? "No verified Demo account" : "Deriv not connected"}</span></div></div><div className="terminal-user"><i className={`trade-connection-dot ${status}`}/><span>{status === "connected" ? "CONNECTED" : "OFFLINE"}</span></div></header>
        <div className="trade-content">{derivConnected && <div className="terminal-success-notice">Deriv authorization returned. Verifying your connected account…</div>}{error && <div className="terminal-error">{error}</div>}
          <div className="trade-workspace-grid"><section className="terminal-panel trade-chart-panel"><div className="terminal-panel-head"><div><h2>{picked?.displayName ?? "Selected market"}</h2><p>{symbol || "—"} · Deriv OHLC</p></div><div className="trade-chart-price"><b>{last ? last.quote.toLocaleString(undefined, { maximumFractionDigits: 8 }) : "—"}</b><span>{last ? "LIVE PRICE" : "WAITING FOR TICK"}</span></div></div><DerivCandlestickChart symbol={symbol || "market"} timeframe={timeframe} onTimeframeChange={setTimeframe} candles={candles} historyReadyKey={candlesReadyKey} currentPrice={status === "connected" ? last?.quote ?? null : null} signals={chartSignals} demoTrades={demoTrades.filter(trade => trade.market_symbol === symbol).map(trade => ({ id: trade.id, signal_id: trade.signal_id, contract_id: trade.contract_id, market_symbol: trade.market_symbol, direction: trade.direction, status: trade.status, opened_at: trade.opened_at, closed_at: trade.closed_at }))} loading={candlesLoading} error={candlesError} analysis={{ direction: currentAnalysis.direction, risk: currentAnalysis.risk, trendBps: currentAnalysis.trendBps, momentumBps: currentAnalysis.momentumBps, support: currentAnalysis.support, resistance: currentAnalysis.resistance }}/><div className="trade-chart-foot"><span><i className={status === "connected" ? "is-live" : ""}/> {status === "connected" ? "Deriv market stream connected" : "Market stream reconnecting"}</span><span>{candles.length} real OHLC candles</span></div></section>
            <aside className="terminal-panel trade-order-panel"><div className="trade-panel-title"><div><span className="terminal-breadcrumb">CONTRACT TYPE</span><h2>Rise / Fall</h2></div><span className="trade-mode-pill">DEMO</span></div><div className="trade-order-fields"><label className="trade-field">Contract time<select value={contractDurationMinutes} onChange={event => setContractDurationMinutes(Number(event.target.value))}>{[1, 2, 5, 10, 15].map(value => <option key={value} value={value}>{value} {value === 1 ? "minute" : "minutes"}</option>)}</select></label><label className="trade-field">Stake ({String(selectedDemoAccount?.currency ?? "currency")})<input type="number" min="0.35" max={demoRisk.max_stake} step="0.01" value={demoStake} onChange={event => setDemoStake(event.target.value)}/></label></div><div className={`trade-ai-decision ${tradeDecision.toLowerCase()}`}><div><span><Activity size={14}/> AI DECISION</span><b>{tradeDecision}</b></div><p>{tradeExplanation}</p><small>Risk {currentAnalysis.risk} · {ticks.length >= 40 ? `rule score ${currentAnalysis.evidenceScore}/90` : "collecting evidence"} · score is not probability</small></div><div className="trade-direction-buttons"><button className="trade-rise-button" disabled={!tradingReady || tradeDecision !== "RISE"} onClick={() => matchingSignal && void executeDemo(matchingSignal.id)}>{demoBusy && tradeDecision === "RISE" ? "Requesting…" : "REQUEST RISE QUOTE"}</button><button className="trade-fall-button" disabled={!tradingReady || tradeDecision !== "FALL"} onClick={() => matchingSignal && void executeDemo(matchingSignal.id)}>{demoBusy && tradeDecision === "FALL" ? "Requesting…" : "REQUEST FALL QUOTE"}</button></div><div className="trade-auto-controls"><button className="trade-automate-button" type="button" aria-pressed={automationActive} onClick={toggleAutomation}>{automationActive ? "STOP AUTOMATION ? DEMO" : "AUTOMATE INTELLIGENTLY ? DEMO"}</button><div className="trade-worker-status"><span>AUTOMATION ? CURRENT TAB SESSION</span><b>{automationStatus}</b></div><button className="trade-risk-stop" type="button" disabled={!selectedDemoAccount || accountStatus !== "connected"} onClick={() => void toggleDemoStop()}>{demoRisk.trading_enabled && !demoRisk.emergency_stop ? "EMERGENCY STOP · DISABLE NEW ORDERS" : "ENABLE MANUAL DEMO ORDERS"}</button></div>{demoProposal && <div className="trade-proposal"><span>LIVE DERIV PROPOSAL · EXPIRES {new Date(demoProposal.expiresAt).toLocaleTimeString()}</span><b>{demoProposal.direction} · {demoProposal.contractType}</b><p>Stake {demoProposal.currency} {demoProposal.stake.toFixed(2)} · payout {demoProposal.currency} {demoProposal.payout.toFixed(2)} · {demoProposal.durationMinutes} {demoProposal.durationMinutes === 1 ? "minute" : "minutes"}</p><small>Account {demoProposal.accountId} · {demoProposal.symbol}</small><button className="trade-confirm-button" disabled={demoBusy} onClick={() => void confirmDemoPurchase()}>{demoBusy ? "Confirming with Deriv…" : `CONFIRM ${demoProposal.direction} PURCHASE`}</button><button className="trade-cancel-button" disabled={demoBusy} onClick={() => setDemoProposal(null)}>Cancel proposal</button></div>}{demoError && <div className="analysis-save-error">{demoError}</div>}{accountStatus !== "connected" && <a className="connect-deriv-button" href="/api/deriv/oauth/start">Connect Deriv securely</a>}{accountStatus === "connected" && !demoAccounts.length && <p className="trade-help">No verified Demo Options account was returned. Live accounts cannot be selected for orders.</p>}{!matchingSignal && <p className="trade-help">A fresh, verified signal matching the current analysis is required before requesting a quote.</p>}</aside></div>
          <section className="terminal-panel trade-screen-panel" aria-labelledby="screen-observer-title"><div className="terminal-panel-head"><div><h2 id="screen-observer-title"><MonitorUp size={15}/> Share Screen · visual market observer</h2><p>Frames are analysed every 15 seconds while sharing is active. Audio is off; images are not saved.</p></div><span className={`unavailable-badge ${screenShareActive ? "screen-live" : ""}`}>{screenShareActive ? visualBusy ? "ANALYSING FRAME" : "OBSERVING" : "OFF"}</span></div><div className="trade-screen-consent">Choose a Deriv chart window or tab in the browser permission prompt. Each frame is sent to the configured OpenAI vision service for transient analysis. Hide credentials and personal information before sharing. Do not share a screen containing passwords, API keys, tokens, or account identifiers.</div><div className="trade-screen-controls">{screenShareActive ? <button type="button" className="trade-screen-stop" onClick={stopScreenShare}><MonitorOff size={14}/> Stop sharing</button> : <button type="button" className="trade-screen-start" disabled={!symbol || !markets.length || !selectedDemoAccount || accountStatus !== "connected"} onClick={() => void startScreenShare()}><MonitorUp size={14}/> Share Screen</button>}<span>{screenShareActive ? `Selected market ${picked?.displayName ?? symbol} · ${timeframe}s · Demo context` : "No screen is being captured"}</span></div>{screenShareError && <p className="trade-screen-error" role="status">{screenShareError}</p>}{visualResult && <div className="trade-screen-result"><div className="trade-screen-result-head"><b>AI observation · {new Date(visualResult.observedAt).toLocaleTimeString()}</b><strong className={visualResult.decision.direction.toLowerCase()}>{visualResult.decision.direction}</strong></div><div className="trade-screen-facts"><span>Detected market <b>{visualResult.visual.marketSymbol ?? "Unclear"}</b></span><span>Detected timeframe <b>{visualResult.visual.timeframeSeconds ? `${visualResult.visual.timeframeSeconds}s` : "Unclear"}</b></span><span>Visual / API <b>{visualResult.visualVerification} / {visualResult.apiVerification}</b></span><span>Screen confidence <b>{Math.round(visualResult.visual.confidence * 100)}%</b></span><span>Visible stake <b>{visualResult.visual.visibleStake ?? "Unclear"} {visualResult.visual.visibleCurrency ?? ""}</b></span></div><p>{visualResult.explanation}</p><div className="trade-screen-facts"><span>Platform <b>{visualResult.visual.platform ?? "Unidentified"}</b></span><span>Trend / pattern <b>{visualResult.visual.chartTrend} · {visualResult.visual.candlePattern ?? "Unclear"}</b></span><span>Support / resistance <b>{visualResult.visual.support ?? "—"} / {visualResult.visual.resistance ?? "—"}</b></span><span>Open contract <b>{visualResult.visual.visibleOpenContract ?? "None visible"} · API status unverified</b></span></div>{visualResult.visual.indicators.length > 0 && <small>Visible indicators: {visualResult.visual.indicators.join(" · ")}</small>}{visualResult.mismatches.length > 0 && <ul>{visualResult.mismatches.map(item => <li key={item}>{item}</li>)}</ul>}<small>Central market rule: {visualResult.analysis.direction} · risk {visualResult.analysis.risk}. Visual observations cannot authorise or submit a trade.</small></div>}</section>
          <section className="terminal-panel trade-ai-panel" id="ai-status"><div className="terminal-panel-head"><div><h2><BrainCircuit size={15}/> AI intelligence</h2><p>Live Deriv ticks and historical candles · deterministic rules · not a calibrated model</p></div><span className="unavailable-badge">{status === "connected" ? "LIVE ANALYSIS" : "NO LIVE FEED"}</span></div><div className="trade-ai-metrics"><div><span>TREND · 20 TICKS</span><b>{currentAnalysis.trendBps === null ? "—" : `${currentAnalysis.trendBps.toFixed(2)} bps`}</b></div><div><span>MOMENTUM · 5 TICKS</span><b>{currentAnalysis.momentumBps === null ? "—" : `${currentAnalysis.momentumBps.toFixed(2)} bps`}</b></div><div><span>VOLATILITY</span><b>{currentAnalysis.volatilityBps === null ? "—" : `${currentAnalysis.volatilityBps.toFixed(2)} bps`}</b></div><div><span>SUPPORT / RESISTANCE</span><b>{currentAnalysis.support ?? "—"} / {currentAnalysis.resistance ?? "—"}</b></div><div><span>EMA 9 / 21</span><b>{currentAnalysis.emaFast === null || currentAnalysis.emaSlow === null ? "—" : currentAnalysis.emaFast > currentAnalysis.emaSlow ? "9 above 21" : "9 below 21"}</b></div><div><span>RSI 14</span><b>{currentAnalysis.rsi14 === null ? "—" : currentAnalysis.rsi14.toFixed(1)}</b></div></div><div className="trade-reasons">{currentAnalysis.evidence.length ? currentAnalysis.evidence.slice(0,4).map(reason => <span key={reason}>{reason}</span>) : <span>{currentAnalysis.explanation}</span>}</div></section>
          <details className="terminal-panel trade-contracts-panel" id="positions"><summary><span>Positions · recent executions · history</span><small>{demoTrades.filter(trade => trade.status === "open").length} open · {demoTrades.length} records</small></summary><div className="trade-contract-list">{demoTrades.length ? demoTrades.slice(0,20).map(trade => <div className="trade-contract-row" key={trade.id}><span className={`history-direction ${trade.direction.toLowerCase()}`}>{trade.direction} · {trade.market_symbol}</span><span>{trade.status.toUpperCase()}</span><span>{trade.currency} {trade.profit_loss === null ? `stake ${Number(trade.stake).toFixed(2)}` : `P/L ${Number(trade.profit_loss).toFixed(2)}`}</span><span>{trade.duration_value ? `${trade.duration_value}${trade.duration_unit ?? "m"}` : trade.duration_ticks ? `${trade.duration_ticks} ticks` : "Time unavailable"} | Contract {trade.contract_id ?? "unconfirmed"}</span>{trade.status === "open" && <button onClick={async () => { const response = await fetch(`/api/deriv/demo/trades/${trade.id}`, { cache: "no-store" }); if (response.ok) { await loadDemo(); await loadAccount(); } else setDemoError("Deriv status could not be refreshed."); }}>Refresh</button>}</div>) : <p className="trade-help">No broker-confirmed contracts are recorded for this account yet.</p>}</div></details>
          <footer className="terminal-footer"><span><i/> Prices and OHLC: Deriv · {candles.length} candles loaded</span><span><ShieldCheck size={13}/> Demo only · live orders locked</span></footer>
        </div></section></main>;
  }

  return <main className="terminal-shell"><aside className="terminal-sidebar"><Link href="/dashboard" className="terminal-brand"><span className="brand-emblem"><BrandMark/></span><b>PURINE <span>AI TRADER</span><small>THINK. ANALYSE. TRADE.</small></b></Link><div className="terminal-nav-label">WORKSPACE</div><Link href="/dashboard" className="terminal-nav active"><LineChart size={16}/> Dashboard</Link><Link href="/trade" className="terminal-nav"><Activity size={16}/> Trade</Link><Link href="/settings" className="terminal-nav"><Settings2 size={16}/> Profile &amp; settings</Link><div className="terminal-nav-label market-nav-label">ACCOUNT</div><div className="terminal-side-status"><i className={accountStatus}/><span>{accountStatus === "connected" ? "Deriv account linked" : accountStatus === "error" ? "Account unavailable" : "Deriv not linked"}</span></div><div className="terminal-sidebar-bottom"><div><CircleHelp size={15}/> Demo execution · Live locked</div><form action={signOutAction}><button><LogOut size={15}/> Sign out</button></form></div></aside>
    <section className="terminal-main"><header className="terminal-header"><div><span className="terminal-breadcrumb">PERSONAL WORKSPACE</span><h1>AI Market Dashboard</h1></div><div className="terminal-user"><span>{userLabel}</span><span className="terminal-user-avatar">{userLabel.slice(0,1).toUpperCase()}</span></div></header>
      <div className="terminal-content">{derivConnected && <div className="terminal-success-notice">Deriv returned to the app. Checking the authorized account now…</div>}<div className="terminal-callout"><ShieldCheck size={17}/><span>Broker trades are recorded only after Deriv confirms a purchase <small>AI signals and proposals are not trades. Live execution is locked.</small></span></div>
        <nav className="dashboard-jump-nav" aria-label="Dashboard sections">
          <a href="#market">Market</a><a href="#analysis">Intelligence</a><a href="#execution">Demo execution</a><a href="#reports">Research</a><a href="#journal">Journal</a>
        </nav>
        <div className="dashboard-section-heading" id="market"><span>01</span><div><h2>Market overview</h2><p>Live Deriv feed, chart, and authorized accounts</p></div></div>
        <section className="terminal-market-bar"><div><label>MARKET</label><select value={symbol} onChange={e => { void flushMarketHistory(); setSymbol(e.target.value); }} disabled={!markets.length}>{markets.length ? markets.map(m => <option key={m.symbol} value={m.symbol}>{m.displayName} · {m.symbol}</option>) : <option value="">Loading official market list…</option>}</select></div><div className={`deriv-live-status ${status}`}><i/>{status === "connected" ? "LIVE DATA CONNECTED" : status === "connecting" ? "CONNECTING TO DERIV" : "RECONNECTING"}</div><div className="terminal-market-code">{picked?.symbol ?? "—"}</div></section>
        {error && <div className="terminal-error">{error}</div>}
        <div className="terminal-stats"><div><label>LIVE PRICE</label><strong>{last ? last.quote.toLocaleString(undefined, { maximumFractionDigits: 8 }) : "—"}</strong><small>{last ? "Latest Deriv tick" : "Waiting for first live tick"}</small></div><div><label>SESSION MOVEMENT</label><strong className={change === null ? "" : change >= 0 ? "up" : "down"}>{change === null ? "—" : `${change >= 0 ? "+" : ""}${change.toFixed(4)}%`}</strong><small>Since this subscription began</small></div><div><label>LIVE TICKS</label><strong>{ticks.length}</strong><small>Current connection sample</small></div><div><label>MARKET CONNECTION</label><strong className="connection-word">{status === "connected" ? <><Wifi size={15}/> Connected</> : <><WifiOff size={15}/> {status === "connecting" ? "Connecting" : "Retrying"}</>}</strong><small>Official Deriv public stream</small></div></div>
        <div className="terminal-columns"><section className="terminal-panel price-panel"><div className="terminal-panel-head"><div><h2>Live market chart</h2><p>{picked?.displayName ?? "Market"} · live Deriv OHLC</p></div><span className="price-feed-badge"><i/> {status === "connected" ? "LIVE" : "RECONNECTING"}</span></div><DerivCandlestickChart symbol={symbol || "market"} timeframe={timeframe} onTimeframeChange={setTimeframe} candles={candles} historyReadyKey={candlesReadyKey} currentPrice={status === "connected" ? last?.quote ?? null : null} signals={chartSignals} demoTrades={demoTrades.filter(trade => trade.market_symbol === symbol).map(trade => ({ id: trade.id, signal_id: trade.signal_id, contract_id: trade.contract_id, market_symbol: trade.market_symbol, direction: trade.direction, status: trade.status, opened_at: trade.opened_at, closed_at: trade.closed_at }))} loading={candlesLoading} error={candlesError} analysis={{ direction: currentAnalysis.direction, risk: currentAnalysis.risk, trendBps: currentAnalysis.trendBps, momentumBps: currentAnalysis.momentumBps, support: currentAnalysis.support, resistance: currentAnalysis.resistance }}/><div className="chart-time-foot"><span>Latest quote <b>{last ? last.quote : "—"}</b></span><span>{last ? new Date(last.epoch * 1000).toLocaleTimeString() : "Awaiting tick"}</span></div></section>
          <section className="terminal-panel account-panel"><div className="terminal-panel-head"><div><h2>Deriv account</h2><p>OAuth authorized account details</p></div><div className={`account-dot ${accountStatus}`}/></div>{accountStatus === "connected" && accounts.length ? <div className="account-list">{accounts.map((account, i) => { const kind = String(account.account_type ?? account.type ?? "").toLowerCase(); const isDemo = kind === "demo" || account.is_virtual === true; const mode = isDemo ? "DEMO" : kind === "real" ? "LIVE" : "MODE UNVERIFIED"; return <div className="account-item" key={String(account.account_id ?? account.loginid ?? i)}><div className="account-initial">D</div><div><b>{String(account.account_name ?? account.loginid ?? account.account_id ?? `Account ${i + 1}`)}</b><span>{mode} {typeof account.currency === "string" ? `· ${account.currency}` : ""} {typeof account.balance === "number" ? `· Balance ${account.balance.toLocaleString()}` : "· Balance unavailable"}</span></div><i>{mode}</i></div>; })}</div> : <div className="account-empty"><div className="account-empty-icon"><Radio size={19}/></div><b>{accountStatus === "checking" ? "Checking authorization" : accountStatus === "error" ? "Account details unavailable" : accountStatus === "connected" ? "No Options accounts returned" : "Connect your Deriv account"}</b><span>{accountStatus === "error" ? "Check your app registration and permissions." : accountStatus === "connected" ? "Deriv authorized this app, but did not return an Options account." : "Authorize securely with Deriv to view your account information."}</span>{accountStatus !== "connected" && <a href="/api/deriv/oauth/start" className="connect-deriv-button">Connect Deriv securely</a>}</div>}{accountStatus === "connected" && <button className="disconnect-deriv" onClick={async () => { await fetch("/api/deriv/disconnect", { method: "POST" }); setAccounts([]); setAccountStatus("disconnected"); }}>Disconnect Deriv</button>}<div className="account-security"><ShieldCheck size={14}/> OAuth token is encrypted server-side. Real account orders are disabled.</div></section></div>
        <div className="dashboard-section-heading" id="analysis"><span>02</span><div><h2>Market intelligence</h2><p>Current decision and verified signal outcomes</p></div></div><div className="terminal-columns lower-terminal">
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
        <div className="dashboard-section-heading" id="execution"><span>03</span><div><h2>Execution &amp; risk</h2><p>Broker-confirmed Demo contracts and saved limits</p></div></div><section className="terminal-panel backtest-panel">
          <div className="terminal-panel-head"><div><h2>Deriv Demo execution</h2><p>Manual confirmation only · verified Demo account endpoint · no real account orders</p></div><button type="button" className="backtest-button" onClick={() => void toggleDemoStop()}>{demoRisk.emergency_stop ? "Enable Demo" : "Emergency STOP"}</button></div>
            <p className="backtest-disclaimer">A quote is not a trade. Review the broker proposal, then explicitly confirm each Demo purchase. Only a confirmed Deriv purchase creates an entry marker or counts as a contract. Keep this dashboard open to refresh contract status; no unattended worker is deployed. Live execution remains locked.</p>
          <form className="journal-form" onSubmit={saveDemoRisk}>
            <label>Maximum stake<input name="max_stake" type="number" min="0.35" step="0.01" defaultValue={demoRisk.max_stake} required/></label><label>Daily loss limit<input name="daily_loss_limit" type="number" min="0.35" step="0.01" defaultValue={demoRisk.daily_loss_limit} required/></label><label>Maximum drawdown<input name="max_drawdown" type="number" min="0.35" step="0.01" defaultValue={demoRisk.max_drawdown} required/></label><label>Loss streak limit<input name="max_consecutive_losses" type="number" min="1" max="20" defaultValue={demoRisk.max_consecutive_losses} required/></label><label>Open contract limit<input name="max_open_contracts" type="number" min="1" max="5" defaultValue={demoRisk.max_open_contracts} required/></label><label>Daily trade limit<input name="max_daily_trades" type="number" min="1" max="100" defaultValue={demoRisk.max_daily_trades} required/></label><label>Loss cooldown seconds<input name="cooldown_seconds" type="number" min="0" max="86400" defaultValue={demoRisk.cooldown_seconds} required/></label><button type="submit" className="backtest-button">Save Demo limits</button>
          </form>
          <label>Demo stake<input aria-label="Demo stake" type="number" min="0.35" step="0.01" value={demoStake} onChange={event => setDemoStake(event.target.value)}/></label>
          <label>Verified Deriv Demo account<select aria-label="Verified Deriv Demo account" value={selectedDemoAccountId} onChange={event => { selectDemoAccount(event.target.value); }}><option value="">Select a Demo account</option>{demoAccounts.map(account => <option key={String(account.account_id)} value={String(account.account_id)}>{String(account.account_name ?? account.loginid ?? account.account_id)} · {String(account.currency ?? "currency unavailable")} · balance {typeof account.balance === "number" ? account.balance.toLocaleString() : "unavailable"}</option>)}</select></label>
          {demoProposal && <div className="accuracy-card"><div><span>Deriv Demo proposal · expires {new Date(demoProposal.expiresAt).toLocaleTimeString()}</span><b>{demoProposal.direction} · {demoProposal.contractType}</b></div><small>Account {demoProposal.accountId} · {demoProposal.symbol} · stake {demoProposal.currency} {demoProposal.stake.toFixed(2)} · payout {demoProposal.currency} {demoProposal.payout.toFixed(2)} · {demoProposal.durationMinutes} {demoProposal.durationMinutes === 1 ? "minute" : "minutes"}</small><div className="journal-submit-row"><button type="button" className="backtest-button" disabled={demoBusy || Date.now() >= demoProposal.expiresAt} onClick={() => void confirmDemoPurchase()}>Confirm Demo purchase</button><button type="button" className="backtest-button" disabled={demoBusy} onClick={() => setDemoProposal(null)}>Cancel proposal</button></div></div>}
          <div className="accuracy-card"><div><span>Execution mode</span><b>{demoRisk.trading_enabled && !demoRisk.emergency_stop ? "DEMO ENABLED" : "STOPPED"}</b></div><small>Max stake {demoRisk.max_stake} · daily loss {demoRisk.daily_loss_limit} · max open {demoRisk.max_open_contracts} · max daily {demoRisk.max_daily_trades}</small></div>
          {selectedDemoPerformance ? <><div className="backtest-results"><div><span>Open Demo contracts</span><b>{selectedDemoPerformance.open_contracts}</b><small>Confirmed Deriv purchases</small></div><div><span>Unresolved purchases</span><b>{selectedDemoPerformance.unresolved_purchases}</b><small>Check Deriv statement; retry blocked</small></div><div><span>Completed Demo contracts</span><b>{selectedDemoPerformance.completed_contracts}</b><small>All saved settlements · {selectedDemoPerformance.currency}</small></div><div><span>Actual stake total</span><b>{selectedDemoPerformance.actual_stake_total.toFixed(2)} {selectedDemoPerformance.currency}</b><small>Confirmed purchases only</small></div><div><span>Realized payout total</span><b>{selectedDemoPerformance.realized_payout_total.toFixed(2)} {selectedDemoPerformance.currency}</b><small>Buy price plus Deriv-reported P/L</small></div><div><span>Deriv-reported net P/L</span><b>{selectedDemoPerformance.realized_profit_loss.toFixed(2)} {selectedDemoPerformance.currency}</b><small>Settled contracts for this account</small></div><div><span>Wins / losses / breakeven</span><b>{selectedDemoPerformance.winning_contracts} / {selectedDemoPerformance.losing_contracts} / {selectedDemoPerformance.breakeven_contracts}</b><small>Deriv-confirmed Demo settlements</small></div></div><small>Account {selectedDemoPerformance.account_id} · Demo account statistics shown separately by account and currency.</small></> : <div className="history-empty">Select a verified Demo account to view its broker-recorded performance.</div>}
          {demoError && <div className="analysis-save-error">{demoError}</div>}
          {signals.filter(item => item.direction !== "WAIT" && item.risk_level !== "high" && item.risk_level !== "unassessed" && Date.now() - new Date(item.evaluated_at).getTime() < 45000 && !demoTrades.some(trade => trade.signal_id === item.id)).slice(0, 3).map(item => <div className="signal-history-row" key={`demo-${item.id}`}><span>{item.direction} · {new Date(item.evaluated_at).toLocaleTimeString()}</span><button type="button" className="backtest-button" disabled={demoBusy || !selectedDemoAccountId || Boolean(demoProposal) || demoRisk.emergency_stop || !demoRisk.trading_enabled || status !== "connected" || accountStatus !== "connected"} onClick={() => void executeDemo(item.id)}>{demoBusy ? "Requesting proposal…" : `Request ${item.direction} proposal`}</button></div>)}
          <div className="signal-history-list">{demoTrades.slice(0, 10).map(trade => <div className="signal-history-row" key={trade.id}><span>{trade.direction} · {trade.market_symbol}<small>Account {trade.account_id} · signal {trade.signal_id}</small></span><span>{trade.status.toUpperCase()} · {trade.currency} {trade.profit_loss == null ? `stake ${Number(trade.stake).toFixed(2)}` : Number(trade.profit_loss).toFixed(2)}</span>{trade.status === "open" && <button className="backtest-button" onClick={async () => { const response = await fetch(`/api/deriv/demo/trades/${trade.id}`, { cache: "no-store" }); if (response.ok) await loadDemo(); else setDemoError("Contract status could not be refreshed."); }}>Refresh status</button>}{trade.status === "purchase_unknown" && <button className="backtest-button" onClick={async () => { const response = await fetch(`/api/deriv/demo/trades/${trade.id}?reconcile=1`, { method: "POST", cache: "no-store" }); const result = await response.json() as { reconciled?: boolean }; await loadDemo(); setDemoError(result.reconciled ? "Purchase confirmed from Deriv statement and saved." : "Deriv could not confirm a unique matching purchase. Retry remains blocked; inspect Deriv Demo statement before taking action."); }}>Reconcile purchase</button>}</div>)}</div>
        </section>
        <div className="dashboard-section-heading" id="reports"><span>04</span><div><h2>Research</h2><p>Evaluate saved market observations</p></div></div><section className="terminal-panel backtest-panel">
          <div className="terminal-panel-head"><div><h2>Historical tick benchmark</h2><p>Saved observations · chronological 70% training / 30% holdout</p></div><button className="backtest-button" onClick={() => void runBacktest()} disabled={backtestRunning || !symbol}>{backtestRunning ? "Evaluating…" : "Run benchmark"}</button></div>
          <p className="backtest-disclaimer">Compares three fixed rule variants on the training segment, then reports the selected variant on later unseen observations. This is directional analysis, not contract simulation or profitability evidence.</p>
          {backtestError && <div className="analysis-save-error">{backtestError}</div>}
          {backtest && <><div className="backtest-results"><div><span>Selected rule set</span><b>{backtest.selectedCandidate}</b></div><div><span>Training hit rate</span><b>{backtest.training.directionalHitRate === null ? "—" : `${(backtest.training.directionalHitRate * 100).toFixed(1)}%`}</b><small>{backtest.training.correctDirectional} / {backtest.training.resolvedDirectional} directional</small></div><div><span>Holdout hit rate</span><b>{backtest.holdout.directionalHitRate === null ? "—" : `${(backtest.holdout.directionalHitRate * 100).toFixed(1)}%`}</b><small>{backtest.holdout.correctDirectional} / {backtest.holdout.resolvedDirectional} directional</small></div><div><span>Source observations</span><b>{backtest.sampleCount.toLocaleString()}</b><small>Per-user stored Deriv ticks</small></div></div><div className="backtest-limitations">{backtest.limitations.map(item => <span key={item}>{item}</span>)}</div></>}
          {!backtest && !backtestError && <div className="backtest-empty">A backtest requires at least 250 saved live observations for this market. Keep the authenticated terminal open to collect them.</div>}
        </section>
        <div className="dashboard-section-heading" id="journal"><span>05</span><div><h2>Journal</h2><p>Your private notes and self-reported trade records</p></div></div><div className="terminal-columns journal-terminal">
          <section className="terminal-panel journal-panel">
            <div className="terminal-panel-head"><div><h2>Trading journal</h2><p>Record your own analysis and manually placed trades</p></div><Clock3 size={16}/></div>
            <p className="journal-disclaimer">Journal entries are user-reported. Verified Deriv Demo contracts and broker results are tracked separately above.</p>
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
