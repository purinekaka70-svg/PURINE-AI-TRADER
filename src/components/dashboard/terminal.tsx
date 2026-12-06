"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { BrandMark } from "@/components/brand/brand-mark";
import { Activity, BrainCircuit, CircleHelp, Clock3, FileClock, Home, LineChart, LogOut, Radio, Settings2, ShieldCheck, Wifi, WifiOff, BriefcaseBusiness, UserRound, MonitorUp, MonitorOff, Menu, X } from "lucide-react";
import { MobileBottomNav } from "@/components/navigation/mobile-bottom-nav";
import { analyzeMarketData } from "@/lib/analysis/engine";
import type { CentralSystemStatus } from "@/lib/analysis/system-status";
import { DerivCandlestickChart, type Candle, type CandleTimeframe } from "@/components/dashboard/deriv-candlestick-chart";
import type { MarketScan as MarketScanData } from "@/lib/analysis/market-scanner";
import type { ChartDrawing } from "@/lib/chart/drawings";
import { isDerivFlag } from "@/lib/deriv/flags";
import type { PersonalLearning } from "@/lib/analysis/personal-learning";

type Market = { symbol: string; displayName: string };
type Tick = { quote: number; epoch: number };
type CandleHistoryRequest = { symbol: string; timeframe: CandleTimeframe; startEpoch: number; candles: Candle[]; oldestFetchedEpoch: number | null };
type Props = { userLabel: string; signOutAction: () => Promise<void>; derivError?: string; derivConnected?: boolean; pageMode?: "dashboard" | "trade" | "activity" };
type StoredSignal = { id: string; market_name: string; direction: "RISE" | "FALL" | "WAIT"; evaluated_at: string; evaluated_epoch?: number; evidence_score: number; outcome: "win" | "loss" | "neutral" | null; outcome_horizon_seconds?: number | null; duration_minutes?: number | null; timeframe_seconds?: number | null; risk_level: string };
type RiskEvent = { id: string; severity: string; event_type: string; created_at: string; details: Record<string, unknown> };
type JournalEntry = { id: string; market_symbol: string; direction: "RISE" | "FALL" | "WAIT"; notes: string; hypothetical: boolean; result: "win" | "loss" | "breakeven" | "unresolved"; created_at: string };
type Performance = { resolvedDirectionalSignals: number; correctDirectionalSignals: number; directionalHitRate: number | null };
type BacktestSummary = { totalSignals: number; resolvedDirectional: number; correctDirectional: number; directionalHitRate: number | null; coveragePct: number; maxConsecutiveLosses: number };
type BacktestReport = { strategyVersion: string; selectedCandidate: string; sampleCount: number; training: BacktestSummary; holdout: BacktestSummary; limitations: string[] };
type EmpiricalRate = { probability: number | null; lowerBound95: number | null; wins: number; samples: number; calibrated: boolean };
type DurationRecommendation = { durationMinutes: number; direction: "RISE" | "FALL"; conservativeHistoricalRate: number; sampleCount: number; note: string };
type DemoRisk = { trading_enabled: boolean; emergency_stop: boolean; max_stake: number; daily_loss_limit: number; max_drawdown: number; max_consecutive_losses: number; max_open_contracts: number; max_daily_trades: number; cooldown_seconds: number };
type DemoTrade = { id: string; signal_id: string; account_id: string; account_mode?: "demo"; market_symbol: string; direction: "RISE" | "FALL"; currency: string; duration_ticks: number | null; duration_value: number | null; duration_unit: "s" | "m" | null; signal_timeframe_seconds?: number | null; stake: number; ask_price?: number | null; proposal_expires_at?: string | null; offered_payout?: number | null; profit_loss: number | null; status: string; created_at: string; opened_at: string | null; closed_at: string | null; contract_id: number | null };
type DemoContractSnapshot = { profit: number | null; currentSpot: number | null; status: string; expiresAt?: number | null; sampledAt: number };
type DemoPerformance = { account_id: string; currency: string; open_contracts: number; unresolved_purchases: number; completed_contracts: number; winning_contracts: number; losing_contracts: number; breakeven_contracts: number; actual_stake_total: number; realized_payout_total: number; realized_profit_loss: number };
type MarketScan = { symbol: string; timeframe: number; durationMinutes: number; scannedAt: number; direction: "RISE" | "FALL" | "WAIT"; shortTermBias?: "RISE" | "FALL" | "WAIT"; risk: string; evidenceScore: number; explanation: string; signalId: string | null; structure: MarketScanData | null; empiricalRates?: Record<"RISE" | "FALL", EmpiricalRate>; durationRecommendation?: DurationRecommendation | null; personalLearning?: PersonalLearning };
type VisualResult = { observedAt: string; status: "VERIFIED" | "DISAGREEMENT" | "UNKNOWN" | "NOT_SHARED"; context: { symbol: string; timeframeSeconds: number; stake: number; currency: string; durationMinutes: number; accountMode: "DEMO" }; visual: { platform: string | null; chartVisible: boolean; marketSymbol: string | null; timeframeSeconds: number | null; visiblePrice: number | null; visibleStake: number | null; visibleCurrency: string | null; accountMode: "DEMO" | "LIVE" | "UNKNOWN"; chartTrend: "UP" | "DOWN" | "SIDEWAYS" | "UNCLEAR"; candlePattern: string | null; support: number | null; resistance: number | null; breakout: string | null; reversal: string | null; indicators: string[]; visibleOpenContract: string | null; confidence: number; uncertainty: string }; direction: "RISE" | "FALL" | "WAIT"; decision: { direction: "RISE" | "FALL" | "WAIT"; explanation: string }; explanation: string; mismatches: string[]; apiVerification: "VERIFIED" | "DISAGREEMENT" | "UNKNOWN" | "NOT_SHARED"; visualVerification: "VERIFIED" | "DISAGREEMENT" | "UNKNOWN" | "NOT_SHARED"; overallVerification: "VERIFIED" | "DISAGREEMENT" | "UNKNOWN" | "NOT_SHARED"; api: { symbol: string; timeframeSeconds: number; latestPrice: number | null; latestTickEpoch: number | null; candleCount: number } | null; analysis: { direction: "RISE" | "FALL" | "WAIT"; risk: string; evidence: string[]; rejectionReasons: string[] }; executionAllowed: false };

function ScannerReport({ scan, direction, bias = "WAIT", phase, alert, stake, currency, duration, onReview, onIgnore }: { scan: MarketScanData | null; direction: "RISE" | "FALL" | "WAIT"; bias?: "RISE" | "FALL" | "WAIT"; phase: string; alert: boolean; stake: string; currency: string; duration: number; onReview: () => void; onIgnore: () => void }) {
  if (!scan) return <section className="market-scanner-card"><b>AI MARKET SCANNER</b><p>{phase || "Scan the selected Deriv market to calculate levels, structure and both directional setups."}{phase.startsWith("Retrieving") && <span className="scanner-stage-active"> ? live scan in progress</span>}</p></section>;
  const format = (value: number | null) => value === null ? "?" : value.toLocaleString(undefined, { maximumSignificantDigits: 8 });
  const confirmed = scan.setups.RISE.status === "CONFIRMED" ? scan.setups.RISE : scan.setups.FALL.status === "CONFIRMED" ? scan.setups.FALL : null;
  return <section className="market-scanner-card" aria-live="polite">
    <div className="market-scanner-head"><div><b>AI MARKET REPORT</b><small>{scan.market} | {scan.timeframeSeconds / 60}m chart | {scan.durationMinutes}m contract | {((scan.forecastTimeframeSeconds ?? scan.timeframeSeconds) / 60)}m forecast candles | {new Date(scan.scannedAt * 1000).toLocaleTimeString()}</small></div><span className={`scanner-trend ${direction === "WAIT" && bias !== "WAIT" ? bias.toLowerCase() === "rise" ? "bullish" : "bearish" : scan.trend.toLowerCase()}`}>{direction === "WAIT" && bias !== "WAIT" ? `${bias} CANDIDATE` : `${scan.trend} BIAS`}</span></div>
    <div className={`scanner-forecast ${(direction !== "WAIT" ? direction : bias !== "WAIT" ? bias : scan.trend === "BULLISH" ? "RISE" : scan.trend === "BEARISH" ? "FALL" : "WAIT").toLowerCase()}`}><strong>{direction !== "WAIT" ? direction : bias !== "WAIT" ? `${bias} CANDIDATE` : scan.trend === "BULLISH" ? "RISE BIAS" : scan.trend === "BEARISH" ? "FALL BIAS" : "WAIT"}</strong><span>{direction !== "WAIT" ? `Verified ${scan.durationMinutes}-minute contract-horizon forecast` : bias !== "WAIT" ? `${scan.durationMinutes}-minute contract-horizon ${bias} candidate · entry confirmation pending` : "Contract-horizon direction unclear · entry confirmation pending"}</span><small>{scan.momentum} momentum · direction updates from completed forecast candles</small></div>
    {alert && confirmed && <div className="scanner-entry-alert" role="alert"><strong>AI ENTRY OPPORTUNITY DETECTED</strong><span>Direction: {confirmed.direction} ? Market: {scan.market}</span><span>Current: {format(scan.currentPrice)} ? Entry: {format(confirmed.entryLow)}?{format(confirmed.entryHigh)}</span><span>Duration: {duration} minutes ? Stake: {currency} {Number(stake).toFixed(2)}</span><p>{confirmed.reason} Place the Demo order directly with the selected stake.</p><div><button type="button" onClick={onReview}>REVIEW ENTRY</button><button type="button" onClick={onIgnore}>IGNORE</button></div></div>}
  </section>;
}

function OpenTradeCard({ trade, snapshot, closing, onClose }: { trade: DemoTrade; snapshot?: DemoContractSnapshot; closing: boolean; onClose: () => void }) {
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const profit = snapshot?.profit;
  const durationMs = Number(trade.duration_value) * (trade.duration_unit === "s" ? 1000 : 60_000);
  const startMs = Date.parse(trade.opened_at ?? trade.created_at);
  const expiryMs = snapshot?.expiresAt ? snapshot.expiresAt * 1000 : Number.isFinite(startMs) && durationMs > 0 ? startMs + durationMs : null;
  const seconds = expiryMs === null ? null : Math.max(0, Math.ceil((expiryMs - clock) / 1000));
  const remaining = seconds === null ? "—" : seconds === 0 ? "Settling" : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return <article className={`trade-open-position ${trade.direction.toLowerCase()}`} aria-label={`Open ${trade.direction} contract ${trade.contract_id ?? ""}`}>
    <div className="trade-open-position-head"><span><i/> OPEN {trade.direction} · #{trade.contract_id}</span><b>{remaining}</b></div>
    <div className="trade-open-position-metrics"><span>Stake <b>{trade.currency} {Number(trade.stake).toFixed(2)}</b></span><span>Live P/L <b className={profit == null ? "pending" : profit >= 0 ? "profit" : "loss"}>{profit == null ? "Checking Deriv…" : `${trade.currency} ${profit.toFixed(2)}`}</b></span></div>
    <button type="button" disabled={closing} onClick={onClose}>{closing ? "CLOSING…" : "CLOSE TRADE AT DERIV PRICE"}</button>
  </article>;
}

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
  const [tradeNavOpen, setTradeNavOpen] = useState(false);
  useEffect(() => {
    if (!tradeNavOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setTradeNavOpen(false); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [tradeNavOpen]);
  const [screenShareError, setScreenShareError] = useState("");
  const [visualBusy, setVisualBusy] = useState(false);
  const [visualResult, setVisualResult] = useState<VisualResult | null>(null);
  const [demoRisk, setDemoRisk] = useState<DemoRisk>({ trading_enabled: false, emergency_stop: true, max_stake: 2, daily_loss_limit: 20, max_drawdown: 50, max_consecutive_losses: 3, max_open_contracts: 1, max_daily_trades: 10, cooldown_seconds: 300 });
  const [demoTrades, setDemoTrades] = useState<DemoTrade[]>([]);
  const [demoContractSnapshots, setDemoContractSnapshots] = useState<Record<string, DemoContractSnapshot>>({});
  const [demoPerformance, setDemoPerformance] = useState<DemoPerformance[]>([]);
  const [demoStake, setDemoStake] = useState("1");
  const [contractDurationMinutes, setContractDurationMinutes] = useState(5);
  const [selectedDemoAccountId, setSelectedDemoAccountId] = useState("");
  const [closingTradeId, setClosingTradeId] = useState<string | null>(null);
  const [autoCloseEnabled, setAutoCloseEnabled] = useState(true);
  const [takeProfitAmount, setTakeProfitAmount] = useState("0.10");
  const [autoStopLossEnabled, setAutoStopLossEnabled] = useState(false);
  const [stopLossAmount, setStopLossAmount] = useState("1");
  const [demoError, setDemoError] = useState("");
  const [demoBusy, setDemoBusy] = useState(false);
  const [scanBusy, setScanBusy] = useState(false);
  const scanInFlightRef = useRef(false);
  const [scanError, setScanError] = useState("");
  const [scanResult, setScanResult] = useState<MarketScan | null>(null);
  const [forecastEntryDrawing, setForecastEntryDrawing] = useState<{ context: string; direction: "RISE" | "FALL"; signalId: string; expiresAt: number; drawing: ChartDrawing } | null>(null);
  const forecastEntryDrawingRef = useRef<typeof forecastEntryDrawing>(null);
  const chartDemoTrades = useMemo(() => demoTrades.filter(trade => trade.market_symbol === symbol).map(trade => ({ id: trade.id, signal_id: trade.signal_id, contract_id: trade.contract_id, market_symbol: trade.market_symbol, direction: trade.direction, status: trade.status, opened_at: trade.opened_at, closed_at: trade.closed_at })), [demoTrades, symbol]);
  const visibleChartScan = scanResult?.symbol === symbol && scanResult.timeframe === timeframe && scanResult.structure ? scanResult : null;
  const chartAutomaticDrawings = useMemo(() => {
    if (!visibleChartScan) return [];
    const winningTrade = visibleChartScan.signalId ? demoTrades.find(trade => trade.signal_id === visibleChartScan.signalId && (trade.status === "won" || trade.status === "sold") && Number(trade.profit_loss) > 0) : undefined;
    const currentEntry = forecastEntryDrawing?.context.startsWith(`${symbol}|${timeframe}|`) && !demoTrades.some(trade => trade.signal_id === forecastEntryDrawing.signalId && (trade.status === "won" || trade.status === "sold") && Number(trade.profit_loss) > 0) ? [forecastEntryDrawing.drawing] : [];
    const planDirection = visibleChartScan.direction === "RISE" || visibleChartScan.direction === "FALL" ? visibleChartScan.direction : visibleChartScan.shortTermBias;
    const plan = visibleChartScan.structure.drawings.filter(drawing => {
      const direction = /^scan-(RISE|FALL)-(zone|confirmation|invalidation|target)-/.exec(drawing.id)?.[1];
      if (winningTrade && direction === winningTrade.direction) return false;
      return /^scan-MAJOR_(SUPPORT|RESISTANCE)-/.test(drawing.id)
        || direction === planDirection && /^scan-(RISE|FALL)-(zone|confirmation|invalidation|target)-/.test(drawing.id);
    });
    return [...plan, ...currentEntry];
  }, [visibleChartScan, demoTrades, forecastEntryDrawing, symbol, timeframe]);
  const [scanPhase, setScanPhase] = useState("");
  const [entryAlert, setEntryAlert] = useState(false);
  const currentEntryAlertKeyRef = useRef<string | null>(null);
  const ignoredEntryAlertKeyRef = useRef<string | null>(null);
  const [systemStatus, setSystemStatus] = useState<CentralSystemStatus>({ state: "COLLECTING_MARKET_DATA", updatedAt: new Date().toISOString(), detail: "Waiting for current Deriv market and account state." });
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
  const workspaceSyncAtRef = useRef(Date.now());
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
  const contractDurationMinutesRef = useRef(5);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const screenRequestRef = useRef<AbortController | null>(null);
  const visualBusyRef = useRef(false);
  const automationActiveRef = useRef(false);
  const scanMarketRef = useRef<() => Promise<void>>(async () => undefined);
  const automationBusyRef = useRef(false);
  const autoCloseBusyRef = useRef(new Set<string>());
  const runAutomatedDemoRef = useRef<(signalId: string, accountId: string) => Promise<void>>(async () => undefined);
  const automationContextRef = useRef({ symbol: "", accountId: "" });
  const automatedSignalsRef = useRef(new Set<string>());
  const pageModeRef = useRef(pageMode);
  const lastBackgroundAnalysisEpochRef = useRef(0);
  const backgroundAnalysisInFlightRef = useRef(false);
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
  useEffect(() => { pageModeRef.current = pageMode; }, [pageMode]);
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
      const verifiedAccounts = records(data.accounts);
      setAccounts(verifiedAccounts); setAccountStatus("connected");
      setSelectedDemoAccountId(current => current || String(verifiedAccounts.find(account => (String(account.account_type ?? account.type ?? "").toLowerCase() === "demo" || account.is_virtual === true) && typeof account.account_id === "string")?.account_id ?? ""));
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
    if (backgroundAnalysisInFlightRef.current) return;
    backgroundAnalysisInFlightRef.current = true;
    try {
      const response = await fetch("/api/analysis/evaluate", { method: "POST", headers: { "content-type": "application/json" }, cache: "no-store", body: JSON.stringify({ symbol: market, marketName, timeframe: timeframeRef.current, durationMinutes: contractDurationMinutesRef.current, ticks: window, candles: candlesRef.current.slice(-120).map(c => ({ epoch: Number(c.time), open: c.open, high: c.high, low: c.low, close: c.close })) }) });
      const result = await response.json() as { error?: string; analysis?: { risk?: string; evidenceScore?: number }; decision?: { direction?: "RISE" | "FALL" | "WAIT"; explanation?: string; evaluatedAt?: string }; shortTermBias?: "RISE" | "FALL" | "WAIT"; marketScan?: MarketScanData | null; empiricalDirectionalRates?: { RISE: EmpiricalRate; FALL: EmpiricalRate }; durationOutlook?: { recommendation: DurationRecommendation | null }; personalLearning?: PersonalLearning; signalId?: string | null };
      if (market !== symbolRef.current || pageModeRef.current === "trade") return;
      if (!response.ok) { if (market === symbolRef.current) setScanResult(null); setAnalysisError(result.error ?? "Analysis could not be saved; waiting for verified market data."); return; }
      if (market === symbolRef.current && result.decision && result.analysis) setScanResult({ symbol: market, timeframe: timeframeRef.current, durationMinutes: contractDurationMinutesRef.current, scannedAt: result.decision.evaluatedAt ? new Date(result.decision.evaluatedAt).getTime() : Date.now(), direction: result.decision.direction ?? "WAIT", shortTermBias: result.shortTermBias ?? "WAIT", risk: result.analysis.risk ?? "unassessed", evidenceScore: result.analysis.evidenceScore ?? 0, explanation: result.decision.explanation ?? "WAIT — NO TRADE. No fresh confirmed entry is available.", signalId: result.signalId ?? null, structure: result.marketScan ?? null, empiricalRates: result.empiricalDirectionalRates ? { RISE: result.empiricalDirectionalRates.RISE, FALL: result.empiricalDirectionalRates.FALL } : undefined, durationRecommendation: result.durationOutlook?.recommendation ?? null, personalLearning: result.personalLearning });
      setAnalysisError("");
      void loadSignalHistory(market);
    } catch { if (market === symbolRef.current) setScanResult(null); setAnalysisError("Signal history is temporarily unavailable; no trade direction is current."); }
    finally { backgroundAnalysisInFlightRef.current = false; }
  }, [loadSignalHistory]);

  const scanMarket = async () => {
    if (!symbol || !picked || scanInFlightRef.current) return;
    scanInFlightRef.current = true;
    setScanBusy(true);
    setScanPhase("Retrieving verified Deriv ticks and historical candles across timeframes");
    setSystemStatus({ state: "ANALYZING", updatedAt: new Date().toISOString(), market: symbol, detail: "Retrieving verified Deriv history and live ticks across supported timeframes." });
    setScanError("");
    try {
      const response = await fetch("/api/analysis/evaluate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ symbol, marketName: picked.displayName, timeframe, durationMinutes: contractDurationMinutes }),
      });
      const result = await response.json() as {
        error?: string;
        analysis?: { direction?: "RISE" | "FALL" | "WAIT"; risk?: string; evidenceScore?: number; explanation?: string };
        decision?: { direction?: "RISE" | "FALL" | "WAIT"; explanation?: string; evaluatedAt?: string };
        shortTermBias?: "RISE" | "FALL" | "WAIT";
        marketScan?: MarketScanData | null;
        systemStatus?: CentralSystemStatus;
        empiricalDirectionalRates?: { RISE: EmpiricalRate; FALL: EmpiricalRate };
        durationOutlook?: { recommendation: DurationRecommendation | null };
        personalLearning?: PersonalLearning;
        signalId?: string | null;
      };
      if (symbol !== symbolRef.current || timeframe !== timeframeRef.current || contractDurationMinutes !== contractDurationMinutesRef.current) return;
      if (!response.ok || !result.analysis || !result.decision) throw new Error(result.error ?? "The live market scan could not be completed.");
      if (result.systemStatus) setSystemStatus(result.systemStatus);
      setScanResult({
        symbol,
        timeframe,
        durationMinutes: contractDurationMinutes,
        scannedAt: result.decision.evaluatedAt ? new Date(result.decision.evaluatedAt).getTime() : Date.now(),
        direction: result.decision.direction ?? "WAIT",
        shortTermBias: result.shortTermBias ?? "WAIT",
        risk: result.analysis.risk ?? "unassessed",
        evidenceScore: result.analysis.evidenceScore ?? 0,
        explanation: result.decision.explanation ?? result.analysis.explanation ?? "WAIT. No verified directional opportunity was found.",
        signalId: result.signalId ?? null,
        structure: result.marketScan ?? null,
        empiricalRates: result.empiricalDirectionalRates ? { RISE: result.empiricalDirectionalRates.RISE, FALL: result.empiricalDirectionalRates.FALL } : undefined,
        durationRecommendation: result.durationOutlook?.recommendation ?? null,
        personalLearning: result.personalLearning,
      });
      setScanPhase("Scan complete · verified structure and entry conditions updated");
      const confirmedDirection = result.decision.direction;
      const confirmedEntry = result.marketScan && (confirmedDirection === "RISE" || confirmedDirection === "FALL") ? result.marketScan.setups[confirmedDirection] : null;
      const visualAgrees = !screenShareActive || Boolean(visualResult?.overallVerification === "VERIFIED" && visualResult.decision.direction === confirmedDirection && Date.now() - new Date(visualResult.observedAt).getTime() < 40_000);
      const alertKey = confirmedEntry?.status === "CONFIRMED" ? `${symbol}:${contractDurationMinutes}:${confirmedEntry.direction}:${confirmedEntry.entryLow?.toFixed(5)}:${confirmedEntry.entryHigh?.toFixed(5)}` : null;
      currentEntryAlertKeyRef.current = alertKey;
      setEntryAlert(Boolean(alertKey && visualAgrees && alertKey !== ignoredEntryAlertKeyRef.current));
      await loadSignalHistory(symbol);
    } catch (error) {
      if (symbol !== symbolRef.current || timeframe !== timeframeRef.current || contractDurationMinutes !== contractDurationMinutesRef.current) return;
      const detail = error instanceof Error ? error.message : "The live market scan failed. No order was requested.";
      setSystemStatus({ state: "ERROR", updatedAt: new Date().toISOString(), market: symbol, detail });
      setScanError(detail);
      setScanPhase("Scan stopped - no analysis was saved");
    } finally {
      scanInFlightRef.current = false;
      setScanBusy(false);
    }
  };
  scanMarketRef.current = scanMarket;

  useEffect(() => {
    if (pageMode !== "trade" || status !== "connected" || !symbol || !markets.length) return;
    let active = true;
    let inFlight = false;
    const run = async () => {
      if (!active || inFlight || status !== "connected") return;
      inFlight = true;
      try { await scanMarketRef.current(); } finally { inFlight = false; }
    };
    void run();
    const timer = setInterval(() => void run(), 15_000);
    return () => { active = false; clearInterval(timer); };
  }, [pageMode, status, symbol, timeframe, contractDurationMinutes, markets]);
  useEffect(() => {
    if (pageMode === "trade" && status !== "connected") setScanPhase("Auto scan paused · waiting for the Deriv live feed to reconnect");
  }, [pageMode, status]);
  useEffect(() => {
    setEntryAlert(false);
    currentEntryAlertKeyRef.current = null;
    ignoredEntryAlertKeyRef.current = null;
    setScanResult(null);
    setScanPhase("");
  }, [symbol, timeframe, contractDurationMinutes]);
  useEffect(() => {
    if (pageMode !== "trade" || !symbol) return;
    let cancelled = false;
    fetch(`/api/market/scans?symbol=${encodeURIComponent(symbol)}&duration=${contractDurationMinutes}&timeframe=${timeframe}`, { cache: "no-store" }).then(async response => {
      const result = await response.json() as { scan?: Record<string, unknown> | null };
      const row = result.scan;
      if (!response.ok || !row || cancelled || row.data_verified !== true || Number(row.duration_minutes) !== contractDurationMinutes) return;
      const scannedAt = Math.floor(new Date(String(row.scanned_at)).getTime() / 1000);
      const scanTimeframe = Number(row.timeframe_seconds) as CandleTimeframe;
      const now = Math.floor(Date.now() / 1000);
      if (!Number.isFinite(scannedAt) || scannedAt > now + 5 || now - scannedAt > 45 || scanTimeframe !== timeframe || ![60, 300, 900, 1800, 3600].includes(scanTimeframe)) return;
      const structure: MarketScanData = {
        market: String(row.market_symbol), scannedAt, currentPrice: Number(row.current_price), timeframeSeconds: scanTimeframe, durationMinutes: Number(row.duration_minutes),
        tickCount: Number(row.tick_count ?? 0), candleCount: Number(row.candle_count ?? 0), analyzedTimeframes: Array.isArray(row.analyzed_timeframes) ? row.analyzed_timeframes.map(Number) : [scanTimeframe],
        trend: row.trend as MarketScanData["trend"], support: Array.isArray(row.support_levels) ? row.support_levels as MarketScanData["support"] : [],
        resistance: Array.isArray(row.resistance_levels) ? row.resistance_levels as MarketScanData["resistance"] : [], structure: String(row.structure),
        momentum: row.momentum as MarketScanData["momentum"], approachingLevel: row.approaching_level as MarketScanData["approachingLevel"],
        breakout: String(row.breakout ?? ""), reversal: String(row.reversal ?? ""),
        setups: { RISE: row.rise_setup as MarketScanData["setups"]["RISE"], FALL: row.fall_setup as MarketScanData["setups"]["FALL"] },
        drawings: Array.isArray(row.drawings) ? row.drawings as MarketScanData["drawings"] : [], findings: Array.isArray(row.findings) ? row.findings.map(String) : [],
        expiresAt: Math.max(scannedAt, ...[row.rise_setup, row.fall_setup].map(value => value && typeof value === "object" ? Number((value as { expiresAt?: number }).expiresAt ?? scannedAt) : scannedAt)),
      };
      if (structure.expiresAt <= now) return;
      const restoredScan: MarketScan = { symbol: structure.market, timeframe: scanTimeframe, durationMinutes: Number(row.duration_minutes), scannedAt: scannedAt * 1000, direction: row.decision_direction as MarketScan["direction"], risk: String(row.risk_level), evidenceScore: Number(row.evidence_score), explanation: String(row.explanation), signalId: typeof row.signal_id === "string" ? row.signal_id : null, structure };
      setScanResult(previous => previous && previous.symbol === restoredScan.symbol && previous.timeframe === restoredScan.timeframe && previous.durationMinutes === restoredScan.durationMinutes && previous.scannedAt > restoredScan.scannedAt ? previous : restoredScan);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [pageMode, symbol, timeframe, contractDurationMinutes]);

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
      const tradeData = await tradesResponse.json() as { trades?: DemoTrade[]; performance?: DemoPerformance[]; systemStatus?: CentralSystemStatus };
      if (riskData.settings) setDemoRisk(riskData.settings);
      if (tradesResponse.ok && tradeData.systemStatus) setSystemStatus(tradeData.systemStatus);
      if (tradesResponse.ok) {
        const trades = tradeData.trades ?? [];
        setDemoTrades(trades);
        setDemoPerformance((tradeData.performance ?? []).map(row => ({ ...row, open_contracts: Number(row.open_contracts), unresolved_purchases: Number(row.unresolved_purchases), completed_contracts: Number(row.completed_contracts), winning_contracts: Number(row.winning_contracts), losing_contracts: Number(row.losing_contracts), breakeven_contracts: Number(row.breakeven_contracts), actual_stake_total: Number(row.actual_stake_total), realized_payout_total: Number(row.realized_payout_total), realized_profit_loss: Number(row.realized_profit_loss) })));
      }
      else setDemoError("Deriv Demo trade history is unavailable. Apply migration 20261205070000.");
    } catch { setDemoError("Deriv Demo trading service is unavailable."); }
  }, []);

  useEffect(() => {
    const openTrades = demoTrades.filter(trade => trade.status === "open");
    if (!openTrades.length) return;
    const monitor = async () => {
      const results = await Promise.all(openTrades.map(async trade => {
        try {
          const response = await fetch(`/api/deriv/demo/trades/${trade.id}`, { cache: "no-store" });
          if (!response.ok) return false;
          const result = await response.json() as { contract?: { is_sold?: boolean; is_expired?: boolean; is_valid_to_sell?: boolean; profit?: number | null; current_spot?: number | null; date_expiry?: number | null; status?: string } };
          const contract = result.contract;
          if (contract) setDemoContractSnapshots(current => ({ ...current, [trade.id]: {
            profit: typeof contract.profit === "number" && Number.isFinite(contract.profit) ? contract.profit : null,
            currentSpot: typeof contract.current_spot === "number" && Number.isFinite(contract.current_spot) ? contract.current_spot : null,
            status: contract.is_sold ? "SOLD" : contract.is_expired ? "EXPIRED" : String(contract.status ?? "OPEN").toUpperCase(),
            expiresAt: Number.isFinite(Number(contract.date_expiry)) && Number(contract.date_expiry) > 0 ? Number(contract.date_expiry) : null,
            sampledAt: Date.now(),
          } }));
          if (contract?.is_sold || contract?.is_expired) return true;
          if (pageMode !== "trade" || trade.account_id !== selectedDemoAccountId || typeof contract?.profit !== "number") return false;
          const oppositeDirection = trade.direction === "RISE" ? "FALL" : "RISE";
          const durationMatches = trade.duration_unit === "m" && Number(trade.duration_value) > 0;
          const reversalScan = scanResult?.symbol === trade.market_symbol
            && scanResult.timeframe === trade.signal_timeframe_seconds
            && scanResult.durationMinutes === Number(trade.duration_value)
            && durationMatches
            && Date.now() - scanResult.scannedAt <= 45_000
            && scanResult.direction === oppositeDirection
            && scanResult.structure?.setups[oppositeDirection].status === "CONFIRMED"
            && (scanResult.structure?.setups[oppositeDirection].expiresAt ?? 0) > Date.now() / 1000;
          const canSellNow = isDerivFlag(contract.is_valid_to_sell);
          const reachedTakeProfit = autoCloseEnabled && canSellNow && contract.profit >= Number(takeProfitAmount);
          const reachedStopLoss = autoStopLossEnabled && canSellNow && contract.profit <= -Number(stopLossAmount);
          const canCloseForReversal = reversalScan && isDerivFlag(contract.is_valid_to_sell) && typeof contract.profit === "number" && Number.isFinite(contract.profit) && contract.profit > 0;
          if ((canCloseForReversal || reachedTakeProfit || reachedStopLoss) && !autoCloseBusyRef.current.has(trade.id)) {
            autoCloseBusyRef.current.add(trade.id);
            try { await closeDemoTrade(trade, false); } finally { autoCloseBusyRef.current.delete(trade.id); }
          } else if (reversalScan && (contract.is_valid_to_sell !== true || !(typeof contract.profit === "number" && contract.profit > 0))) {
            setDemoContractSnapshots(current => ({ ...current, [trade.id]: { ...current[trade.id], profit: contract.profit ?? null, currentSpot: contract.current_spot ?? null, status: isDerivFlag(contract.is_valid_to_sell) ? "REVERSAL VERIFIED · WATCHING FOR PROFIT" : "REVERSAL VERIFIED · WAITING FOR DERIV SELL WINDOW", sampledAt: Date.now() } }));
          }
          return false;
        } catch { return false; }
      }));
      if (results.some(Boolean)) await Promise.all([loadDemo(), loadAccount(selectedDemoAccountId)]);
    };
    void monitor();
    const timer = setInterval(() => void monitor(), 3000);
    return () => clearInterval(timer);
  }, [demoTrades, loadDemo, loadAccount, autoCloseEnabled, autoStopLossEnabled, pageMode, selectedDemoAccountId, scanResult, takeProfitAmount, stopLossAmount]);

  const saveDemoRisk = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const next: DemoRisk = { ...demoRisk, max_stake: Number(form.get("max_stake")), daily_loss_limit: Number(form.get("daily_loss_limit")), max_drawdown: Number(form.get("max_drawdown")), max_consecutive_losses: Number(form.get("max_consecutive_losses")), max_open_contracts: Number(form.get("max_open_contracts")), max_daily_trades: Number(form.get("max_daily_trades")), cooldown_seconds: Number(form.get("cooldown_seconds")) };
    const response = await fetch("/api/deriv/demo/risk", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(next) });
    const result = await response.json() as { error?: string; settings?: DemoRisk };
    if (!response.ok) { setDemoError(result.error ?? "Demo limits could not be saved."); return; }
    setDemoRisk(result.settings ?? next); setDemoError("Trade settings saved.");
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
      if (!automationActiveRef.current || automationContextRef.current.symbol !== symbolRef.current || automationContextRef.current.accountId !== accountId || selectedDemoAccountId !== accountId) {
        setAutomationStatus("STOPPED · MARKET OR ACCOUNT CHANGED");
        return;
      }
      const response = await fetch("/api/deriv/demo/trades", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ intent: "purchase", signalId, direction: automationDecisionRef.current, accountId, stake: Number(demoStake), durationMinutes: contractDurationMinutesRef.current, executionMode: "AUTOMATION" }) });
      const purchase = await response.json() as { error?: string; code?: string; tradeId?: string; contractId?: number; direction?: "RISE" | "FALL"; stake?: number; currency?: string; marketMoved?: boolean; retryBlocked?: boolean };
      if (!response.ok || !purchase.contractId) {
        const refreshForNewSignal = purchase.marketMoved || purchase.code === "signal_already_executed";
        setDemoError(refreshForNewSignal ? "" : purchase.error ?? "Deriv did not confirm the automatic Demo purchase.");
        setAutomationStatus(refreshForNewSignal ? "PAUSED · MARKET UPDATED · REVIEW NEW SCAN" : purchase.retryBlocked ? "STOPPED · RECONCILIATION REQUIRED" : "WAITING · NO TRADE CONFIRMED");
        if (purchase.retryBlocked) { automationActiveRef.current = false; setAutomationActive(false); }
        if (refreshForNewSignal) await scanMarket();
        await Promise.all([loadDemo(), loadAccount(accountId)]);
        return;
      }
      setAutomationStatus("OPEN · DEMO CONTRACT #" + purchase.contractId + " · RISK LIMITS ACTIVE");
      setDemoError("Deriv confirmed Demo contract #" + purchase.contractId + " · " + purchase.direction + " · " + (purchase.currency ?? "USD") + " " + Number(purchase.stake ?? demoStake).toFixed(2) + " stake.");
      await Promise.all([loadDemo(), loadAccount(accountId)]);
      return;
    } catch {
      setDemoError("The automatic purchase response is uncertain. Refresh Demo contract history and balance before retrying.");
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
    if (!window.confirm("Arm automatic Demo trading for " + String(account.account_name ?? account.loginid ?? account.account_id) + "? While armed, confirmed signals may be purchased automatically after fresh Deriv, entry, account, and risk checks. This is Demo-only; it does not enable Live trading. Losses remain possible.")) return;
    automatedSignalsRef.current.clear();
    automationContextRef.current = { symbol, accountId: selectedDemoAccountId };
    automationActiveRef.current = true;
    setAutomationActive(true);
    setAutomationStatus("ARMED · WATCHING VERIFIED SIGNALS · DEMO");
    setDemoError("");
  };

  const executeDemo = async (signalId: string, direction: "RISE" | "FALL") => {
    if (demoBusy) return;
    const demoAccount = accounts.find(account => String(account.account_id ?? "") === selectedDemoAccountId && (String(account.account_type ?? account.type ?? "").toLowerCase() === "demo" || account.is_virtual === true));
    if (!demoAccount) { setDemoError("No verified Demo Options account is available."); return; }
    const requestedSymbol = symbolRef.current;
    const requestedDuration = contractDurationMinutesRef.current;
    const requestedStake = Number(demoStake);
    const stakeCurrency = String(demoAccount.currency ?? "USD");
    if (!Number.isFinite(requestedStake) || requestedStake < 0.35) { setDemoError(`Enter a valid stake of at least ${stakeCurrency} 0.35.`); return; }
    if (requestedStake > demoRisk.max_stake) { setDemoError(`Your stake ${stakeCurrency} ${requestedStake.toFixed(2)} is above the configured Demo maximum of ${stakeCurrency} ${Number(demoRisk.max_stake).toFixed(2)}. Change Maximum stake in Settings → Demo risk limits, or lower this stake.`); return; }
    let purchaseSent = false;
    setDemoBusy(true); setDemoError("");
    setSystemStatus({ state: "RISK_VALIDATION", updatedAt: new Date().toISOString(), market: requestedSymbol, detail: "Verifying Demo account, fresh signal, stake limits, and Deriv quote." });
    try {
      purchaseSent = true;
      setSystemStatus({ state: "EXECUTING", updatedAt: new Date().toISOString(), market: requestedSymbol, detail: "Sending the selected stake to Deriv Demo and waiting for its confirmed contract ID." });
      const response = await fetch("/api/deriv/demo/trades", { method: "POST", headers: { "content-type": "application/json" }, cache: "no-store", body: JSON.stringify({ intent: "purchase", signalId, direction, accountId: demoAccount.account_id, stake: requestedStake, durationMinutes: requestedDuration, executionMode: "MANUAL" }) });
      const result = await response.json() as { error?: string; code?: string; tradeId?: string; direction?: "RISE" | "FALL"; stake?: number; payout?: number; currency?: string; durationMinutes?: number; systemStatus?: CentralSystemStatus; marketMoved?: boolean; currentDirection?: "RISE" | "FALL"; contractId?: number; retryBlocked?: boolean; calibration?: { calibrated: boolean; samples: number } };
      if (!response.ok) {
        const refreshForNewSignal = result.marketMoved || result.code === "signal_already_executed";
        setDemoError(refreshForNewSignal ? "" : result.error ?? "Demo order was rejected.");
        if (refreshForNewSignal) {
          setSystemStatus({ state: "ANALYZING", updatedAt: new Date().toISOString(), market: requestedSymbol, detail: "Refreshing verified market data for a new eligible signal." });
          void scanMarket();
        }
        void loadDemo();
        return;
      }
      if (result.systemStatus) setSystemStatus(result.systemStatus);
      if (!result.contractId) { setDemoError(result.error ?? "Deriv did not confirm a Demo contract. Check Demo contract history before retrying."); void Promise.all([loadDemo(), loadAccount(String(demoAccount.account_id))]); return; }
      if (requestedSymbol !== symbolRef.current || String(demoAccount.account_id) !== selectedDemoAccountId || requestedDuration !== contractDurationMinutesRef.current) setDemoError("The order was placed from the selected market, account, duration and stake before the view changed.");
      else setDemoError(`Deriv confirmed Demo contract #${result.contractId} · ${result.direction ?? direction} · ${result.currency ?? "USD"} ${Number(result.stake ?? requestedStake).toFixed(2)} stake.`);
      void Promise.all([loadDemo(), loadAccount(String(demoAccount.account_id))]);
    } catch {
      setDemoError(purchaseSent ? "The purchase response is uncertain. Do not submit again; refresh Deriv contract records and balance to reconcile it." : "Deriv quote request failed. No purchase was submitted.");
      if (purchaseSent) void Promise.all([loadDemo(), loadAccount(String(demoAccount.account_id))]);
    }
    finally { setDemoBusy(false); }
  };

  const closeDemoTrade = async (trade: DemoTrade, requireConfirmation = true) => {
    if (closingTradeId) return;
    if (requireConfirmation && !window.confirm(`Sell Demo contract #${trade.contract_id} at Deriv's current market price? The closing payout may be less than your stake.`)) return;
    setClosingTradeId(trade.id);
    setDemoError("");
    try {
      const response = await fetch(`/api/deriv/demo/trades/${trade.id}/close`, { method: "POST", headers: { "content-type": "application/json" }, cache: "no-store", body: JSON.stringify({}) });
      const result = await response.json() as { error?: string; status?: string; profit?: number; currency?: string };
      if (!response.ok && response.status !== 202) throw new Error(result.error ?? "Deriv could not close this Demo contract.");
      setDemoError(response.status === 202 ? "Deriv accepted the close request; refresh again shortly for settlement." : `Deriv confirmed the close. Verified P/L: ${String(result.currency ?? trade.currency)} ${Number(result.profit ?? 0).toFixed(2)}.`);
      void Promise.all([loadDemo(), loadAccount(trade.account_id)]);
    } catch (error) {
      setDemoError(error instanceof Error ? error.message : "Close response is uncertain. Refresh the contract status before retrying.");
      void Promise.all([loadDemo(), loadAccount(trade.account_id)]);
    } finally { setClosingTradeId(null); }
  };

  const toggleAutoClose = () => {
    if (autoCloseEnabled) { setAutoCloseEnabled(false); return; }
    if (pageMode !== "trade" || accountStatus !== "connected" || !selectedDemoAccount) { setDemoError("Select a verified Demo account on the Trade page before enabling AI close rules."); return; }
    if (!(Number(takeProfitAmount) > 0)) { setDemoError("Take-profit amount must be greater than zero."); return; }
    setDemoError("");
    setAutoCloseEnabled(true);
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
    let inFlight = false;
    const syncWorkspace = async () => {
      if (inFlight || Date.now() - workspaceSyncAtRef.current < 60_000) return;
      inFlight = true;
      workspaceSyncAtRef.current = Date.now();
      const market = symbolRef.current;
      try {
        const accountRefresh = fetch("/api/deriv/account", { cache: "no-store", signal: AbortSignal.timeout(12_000) })
          .then(async response => {
            if (!response.ok) return;
            const data = await response.json() as { connected?: boolean; accounts?: unknown };
            if (data.connected) setAccounts(records(data.accounts));
          })
          .catch(() => undefined);
        await Promise.all([
          accountRefresh,
          loadDemo(),
          loadSignalHistory(market),
          loadJournal(market),
          flushMarketHistory(),
        ]);
      } finally {
        inFlight = false;
      }
    };
    const interval = window.setInterval(() => { void syncWorkspace(); }, 60_000);
    const resumeSync = () => {
      if (document.visibilityState === "visible") void syncWorkspace();
    };
    document.addEventListener("visibilitychange", resumeSync);
    window.addEventListener("focus", resumeSync);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", resumeSync);
      window.removeEventListener("focus", resumeSync);
    };
  }, [flushMarketHistory, loadDemo, loadJournal, loadSignalHistory]);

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
            if (pageModeRef.current !== "trade" && nextWindow.length >= 40 && point.epoch - lastBackgroundAnalysisEpochRef.current >= 30) {
              lastBackgroundAnalysisEpochRef.current = point.epoch;
              void evaluateWindow(symbolRef.current, marketNameRef.current || symbolRef.current, nextWindow);
            }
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
    const latestScan = scanResult?.symbol === symbol && scanResult.timeframe === timeframe && scanResult.durationMinutes === contractDurationMinutesRef.current && Date.now() - scanResult.scannedAt < 45_000 ? scanResult : null;
    const decision = screenShareActive && (!resultContextMatches || !visualResult || visualResult.overallVerification !== "VERIFIED") ? "WAIT" : latestScan?.direction ?? "WAIT";
    const openForAccount = demoTrades.filter(trade => trade.account_id === selectedDemoAccountId && ["reserved", "purchase_unknown", "open"].includes(trade.status)).length;
    if (openForAccount >= Math.max(1, demoRisk.max_open_contracts)) { setAutomationStatus("PAUSED · DEMO OPEN-CONTRACT LIMIT"); return; }
    const signal = signals.find(item => item.market_name === markets.find(market => market.symbol === symbol)?.displayName && item.direction === decision && item.direction !== "WAIT" && !["high", "unassessed"].includes(item.risk_level) && !item.outcome && Date.now() - new Date(item.evaluated_at).getTime() < 45_000 && !demoTrades.some(trade => trade.signal_id === item.id));
    if (signal && !automatedSignalsRef.current.has(signal.id) && !automationBusyRef.current) {
      automatedSignalsRef.current.add(signal.id);
      void runAutomatedDemoRef.current(signal.id, selectedDemoAccountId);
    }
  }, [automationActive, pageMode, symbol, selectedDemoAccountId, demoRisk, status, accountStatus, demoAccounts, visualResult, timeframe, demoStake, screenShareActive, scanResult, signals, demoTrades, markets]);

  useEffect(() => {
    if (pageMode === "trade") return;
    automationActiveRef.current = false;
    setAutomationActive(false);
    setAutoCloseEnabled(false);
  }, [pageMode]);

  useEffect(() => {
    const context = `${symbol}|${timeframe}|${contractDurationMinutes}`;
    const scan = scanResult;
    const direction = scan?.direction === "RISE" || scan?.direction === "FALL" ? scan.direction : null;
    const setup = direction ? scan?.structure?.setups[direction] : null;
    if (pageMode !== "trade" || !scan || scan.symbol !== symbol || scan.timeframe !== timeframe || scan.durationMinutes !== contractDurationMinutes
        || Date.now() - scan.scannedAt >= 45_000 || !scan.signalId || !direction || !setup || setup.status !== "CONFIRMED" || !scan.structure) {
      forecastEntryDrawingRef.current = null;
      setForecastEntryDrawing(null);
      return;
    }
    const current = forecastEntryDrawingRef.current;
    if (current && current.context === context && current.direction === direction && current.expiresAt > Date.now()) return;
    const epoch = Number(candles.at(-1)?.time);
    const price = scan.structure.currentPrice;
    if (!Number.isInteger(epoch) || !Number.isFinite(price) || price <= 0) {
      forecastEntryDrawingRef.current = null;
      setForecastEntryDrawing(null);
      return;
    }
    const drawing: ChartDrawing = {
      id: `scan-entry-${direction}-${scan.durationMinutes}-${scan.signalId}`,
      tool: "horizontal_line",
      anchors: [{ epoch, price }],
      color: direction === "RISE" ? "#38c99a" : "#ef817b",
      width: 2,
      lineStyle: "solid",
      locked: true,
    };
    const marker = { context, direction, signalId: scan.signalId, expiresAt: scan.structure.expiresAt * 1000, drawing };
    forecastEntryDrawingRef.current = marker;
    setForecastEntryDrawing(marker);
  }, [pageMode, scanResult, symbol, timeframe, contractDurationMinutes, candles]);

  if (pageMode === "trade") {
    const currentCurrency = String(selectedDemoAccount?.currency ?? "").toUpperCase();
    const visualContextMatches = visualResult?.context.symbol === symbol && visualResult.context.timeframeSeconds === timeframe && Math.abs(visualResult.context.stake - Number(demoStake)) <= 0.001 && visualResult.context.currency.toUpperCase() === currentCurrency && visualResult.context.durationMinutes === contractDurationMinutes && Boolean(selectedDemoAccount);
    const freshVisualResult = visualContextMatches && visualResult && Date.now() - new Date(visualResult.observedAt).getTime() < 40_000 ? visualResult : null;
    const freshScan = scanResult?.symbol === symbol && scanResult.timeframe === timeframe && scanResult.durationMinutes === contractDurationMinutes && Date.now() - scanResult.scannedAt < 45_000 ? scanResult : null;
    const openTradesForSelectedMarket = demoTrades.filter(trade => trade.status === "open" && trade.market_symbol === symbol && trade.account_id === selectedDemoAccountId);
    const entryLevelPrice = forecastEntryDrawing?.context === `${symbol}|${timeframe}|${contractDurationMinutes}`
      ? forecastEntryDrawing.drawing.anchors[0]?.price ?? freshScan?.structure?.currentPrice
      : freshScan?.structure?.currentPrice;
    const forecastDirection = freshScan?.direction === "RISE" || freshScan?.direction === "FALL"
      ? freshScan.direction
      : freshScan?.shortTermBias === "RISE" || freshScan?.shortTermBias === "FALL"
        ? freshScan.shortTermBias
        : freshScan?.structure?.trend === "BULLISH" ? "RISE" : freshScan?.structure?.trend === "BEARISH" ? "FALL" : null;
    const entrySetup = forecastDirection ? freshScan?.structure?.setups[forecastDirection] ?? null : null;
    const confirmedEntry = Boolean(entrySetup?.status === "CONFIRMED" && entrySetup.expiresAt > Date.now() / 1000);
    const tradeDecision = !confirmedEntry || (screenShareActive && (!freshVisualResult || freshVisualResult.overallVerification !== "VERIFIED" || freshVisualResult.decision.direction !== freshScan?.direction)) ? "WAIT" : freshScan?.direction ?? "WAIT";
    automationDecisionRef.current = tradeDecision;
    const priceLabel = (price: number | null | undefined) => price == null ? "—" : price.toLocaleString(undefined, { maximumSignificantDigits: 8 });
    const entryZoneExplanation = forecastDirection && entrySetup && entrySetup.status !== "CONFIRMED" && freshScan?.structure && entrySetup.entryLow !== null && entrySetup.entryHigh !== null
      ? (() => {
          const current = freshScan.structure.currentPrice;
          if (current >= entrySetup.entryLow && current <= entrySetup.entryHigh) return null;
          const distance = current < entrySetup.entryLow ? entrySetup.entryLow - current : current - entrySetup.entryHigh;
          const side = current < entrySetup.entryLow ? "below" : "above";
          return `${forecastDirection} forecast: current price ${priceLabel(current)} is ${distance.toFixed(2)} points ${side} the chart reference zone ${priceLabel(entrySetup.entryLow)}-${priceLabel(entrySetup.entryHigh)}. A retest is not required; ${entrySetup.reason}`;
        })()
      : null;
    const scanWaitReason = freshScan?.explanation.replace(/^WAIT(?:\s+because|\s+.*?NO TRADE\.)?\s*/i, "") ?? "No fresh verified entry is available.";
    const timeframeDisagreement = scanWaitReason.match(/Deriv candle trends at ([^.]+) oppose the short-term (RISE|FALL) bias/i);
    const clearScanWaitReason = timeframeDisagreement
      ? `Directional evidence is split: short-term ${timeframeDisagreement[2]} signals conflict with ${timeframeDisagreement[1]} candles.`
      : scanWaitReason.includes("A candle structure confirmation is missing.")
        ? "The confirming candle is missing."
        : scanWaitReason;
    const plannedEntrySummary = forecastDirection && entrySetup
      && entrySetup.entryLow !== null && entrySetup.entryHigh !== null
      && entrySetup.confirmationPrice !== null && entrySetup.invalidationPrice !== null && entrySetup.targetPrice !== null
      ? `Chart context only | zone ${priceLabel(entrySetup.entryLow)}-${priceLabel(entrySetup.entryHigh)} | confirm ${priceLabel(entrySetup.confirmationPrice)} | invalidation ${priceLabel(entrySetup.invalidationPrice)} | target ${priceLabel(entrySetup.targetPrice)}. These levels do not change the fixed-duration contract expiry.`
      : null;
    const entryStatusLabel = entrySetup?.status === "CONFIRMED" ? "ENTRY CONFIRMED" : entrySetup?.status === "INVALIDATED" ? "SETUP INVALIDATED" : entrySetup?.status === "EXPIRED" ? "SCAN EXPIRED" : "ENTRY PENDING";
    const tradeExplanation = tradeDecision === "WAIT"
      ? !freshScan ? `Automatic scan is starting for ${symbol}.`
        : screenShareActive && (!freshVisualResult || freshVisualResult.overallVerification !== "VERIFIED" || freshVisualResult.decision.direction !== freshScan.direction) ? "The shared screen and verified market analysis disagree or are stale; quote requests remain blocked."
        : forecastDirection ? `${entryZoneExplanation ?? `${forecastDirection} bias. ${entrySetup?.reason ?? clearScanWaitReason}`} ${timeframeDisagreement ? clearScanWaitReason : scanWaitReason.includes("A candle structure confirmation is missing.") && !entryZoneExplanation ? "The confirming candle is missing." : ""}`.trim()
            : clearScanWaitReason
      : freshScan?.explanation ?? "No current explanation is available.";
    const canRequestScannedTrade = Boolean(freshScan?.signalId && confirmedEntry && freshScan.direction !== "WAIT" && !["high", "unassessed"].includes(freshScan.risk) && (!screenShareActive || (freshVisualResult?.overallVerification === "VERIFIED" && freshVisualResult.decision.direction === freshScan.direction)));
    const requestTradeBlockReason = (direction: "RISE" | "FALL") => {
      if (!freshScan?.signalId) return "Scan the live market first. No fresh verified signal is available.";
      if (freshScan.direction === "WAIT") return forecastDirection === direction
        ? `${entryZoneExplanation ?? `${direction} bias: ${entrySetup?.reason ?? freshScan.explanation}`} Quote is blocked until the verified entry trigger confirms; stake is not submitted. Automatic scans refresh every 15 seconds.`
        : `${forecastDirection ? `Current bias is ${forecastDirection}` : "No directional bias is confirmed"}. ${direction} quote is blocked. Automatic scans refresh every 15 seconds.`;
      if (freshScan.direction !== direction) return `The latest verified scan confirms ${freshScan.direction}. ${direction} is blocked until a fresh scan confirms it.`;
      if (!confirmedEntry) return `The ${direction} setup has not reached its confirmed entry trigger yet.`;
      if (["high", "unassessed"].includes(freshScan.risk)) return `The ${direction} setup is blocked because risk is ${freshScan.risk}.`;
      if (screenShareActive && (!freshVisualResult || freshVisualResult.overallVerification !== "VERIFIED" || freshVisualResult.decision.direction !== direction)) return "The shared screen and verified market signal do not agree, or the screen check is stale.";
      if (!selectedDemoAccount || accountStatus !== "connected") return "Select and verify a Deriv Demo account first.";
      if (status !== "connected") return "The live Deriv market feed is disconnected. Wait for it to reconnect.";
      if (!demoRisk.trading_enabled || demoRisk.emergency_stop) return "Enable Demo orders in Automation & risk controls and check the emergency stop.";
      if (demoBusy) return "A Deriv request is already in progress.";
      if (!canRequestScannedTrade) return "The current scan has not passed all verified entry checks. Rescan after the market moves.";
      return null;
    };
    const requestDemoQuote = (direction: "RISE" | "FALL") => {
      const blockReason = requestTradeBlockReason(direction);
      if (blockReason) { setDemoError(blockReason); return; }
      if (freshScan?.signalId) void executeDemo(freshScan.signalId, direction);
    };
    return <main className="terminal-shell trade-shell"><aside className="terminal-sidebar trade-sidebar"><Link href="/dashboard" className="terminal-brand"><span className="brand-emblem"><BrandMark/></span><b>PURINE <span>AI TRADER</span><small>THINK. ANALYSE. TRADE.</small></b></Link><nav className="trade-nav" aria-label="Main navigation"><Link href="/dashboard" className="terminal-nav"><Home size={16}/> Home</Link><Link href="/trade" className="terminal-nav active"><LineChart size={16}/> Trade</Link><Link href="/activity" className="terminal-nav"><BriefcaseBusiness size={16}/> Activity</Link><Link href="/settings" className="terminal-nav"><Settings2 size={16}/> Settings</Link></nav><div className="terminal-sidebar-bottom"><div><CircleHelp size={15}/> Demo execution · Live locked</div><form action={signOutAction}><button><LogOut size={15}/> Sign out</button></form></div></aside>
      <section className="terminal-main trade-main"><header className="terminal-header trade-header"><div className="trade-header-market"><div className="trade-market-heading"><button type="button" className="trade-section-menu-button" aria-label="Open Trade sections" aria-expanded={tradeNavOpen} onClick={() => setTradeNavOpen(true)}><Menu size={18}/></button><span className="terminal-breadcrumb">SELECT MARKET</span></div><div className="trade-market-select"><select aria-label="Selected market" value={symbol} onChange={event => { const nextSymbol = event.target.value; if (automationActiveRef.current && automationContextRef.current.symbol !== nextSymbol) { automationActiveRef.current = false; setAutomationActive(false); setAutomationStatus("STOPPED - MARKET CHANGED"); } symbolRef.current = nextSymbol; void flushMarketHistory(); setCandlesReadyKey(""); setCandlesLoading(true); setSymbol(nextSymbol); }} disabled={!markets.length}>{markets.map(market => <option key={market.symbol} value={market.symbol}>{market.displayName} · {market.symbol}</option>)}</select></div></div><div className="trade-account-summary"><span className="trade-mode-pill">DEMO</span><div><select aria-label="Verified Demo account" value={selectedDemoAccountId} onChange={event => { selectDemoAccount(event.target.value); }}><option value="">Select Demo account</option>{demoAccounts.map(account => <option key={String(account.account_id)} value={String(account.account_id)}>{String(account.account_name ?? account.loginid ?? account.account_id)}</option>)}</select><span>{selectedDemoAccount ? `${String(selectedDemoAccount.currency ?? "Currency unavailable")} · ${typeof selectedDemoAccount.balance === "number" ? `Balance ${selectedDemoAccount.balance.toLocaleString()}` : "Balance unavailable"}` : accountStatus === "connected" ? "No verified Demo account" : "Deriv not connected"}</span></div></div><div className="terminal-user"><i className={`trade-connection-dot ${status}`}/><span>{status === "connected" ? "CONNECTED" : "OFFLINE"}</span></div></header>
        <div className="trade-content">{tradeNavOpen && <div className="trade-section-overlay" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setTradeNavOpen(false); }}><nav className="trade-section-drawer" aria-label="Trade sections" role="dialog" aria-modal="true"><div className="trade-section-drawer-head"><b>Trade sections</b><button type="button" aria-label="Close Trade sections" onClick={() => setTradeNavOpen(false)}><X size={18}/></button></div>{[["trade-chart", "Chart"], ["trade-order", "Order & entry"], ["trade-controls", "Automation & risk"]].map(([id, label]) => <a key={id} href={`#${id}`} onClick={event => { const target = document.getElementById(id); if (target instanceof HTMLDetailsElement) target.open = true; setTradeNavOpen(false); window.setTimeout(() => target?.scrollIntoView({ behavior: "smooth", block: "start" }), 0); }}>{label}</a>)}<div className="trade-drawer-tools"><details id="trade-screen" className="terminal-panel trade-screen-panel"><summary className="trade-extra-summary">Share Screen ? visual market observer <span>{screenShareActive ? "Sharing" : "Off"}</span></summary><div className="trade-extra-body"><div className="terminal-panel-head"><div><h2 id="screen-observer-title"><MonitorUp size={15}/> Share Screen · visual market observer</h2><p>AI market observation ? frames are temporary and audio is off</p></div><span className={`unavailable-badge ${screenShareActive ? "screen-live" : ""}`}>{screenShareActive ? visualBusy ? "ANALYSING FRAME" : "OBSERVING" : "OFF"}</span></div><div className="trade-screen-consent">Choose the Deriv window or tab in your browser prompt. Keep credentials and personal information out of the shared view.</div><div className="trade-screen-controls">{screenShareActive ? <button type="button" className="trade-screen-stop" onClick={stopScreenShare}><MonitorOff size={14}/> Stop sharing</button> : <button type="button" className="trade-screen-start" disabled={!symbol || !markets.length || !selectedDemoAccount || accountStatus !== "connected"} onClick={() => void startScreenShare()}><MonitorUp size={14}/> Share Screen</button>}<span>{screenShareActive ? `Selected market ${picked?.displayName ?? symbol} · ${timeframe}s · Demo context` : "No screen is being captured"}</span></div>{screenShareError && <p className="trade-screen-error" role="status">{screenShareError}</p>}{visualResult && <div className="trade-screen-result"><div className="trade-screen-result-head"><b>AI observation · {new Date(visualResult.observedAt).toLocaleTimeString()}</b><strong className={visualResult.decision.direction.toLowerCase()}>{visualResult.decision.direction}</strong></div><div className="trade-screen-facts"><span>Detected market <b>{visualResult.visual.marketSymbol ?? "Unclear"}</b></span><span>Detected timeframe <b>{visualResult.visual.timeframeSeconds ? `${visualResult.visual.timeframeSeconds}s` : "Unclear"}</b></span><span>Visual / API <b>{visualResult.visualVerification} / {visualResult.apiVerification}</b></span><span>Screen confidence <b>{Math.round(visualResult.visual.confidence * 100)}%</b></span><span>Visible stake <b>{visualResult.visual.visibleStake ?? "Unclear"} {visualResult.visual.visibleCurrency ?? ""}</b></span></div><p>{visualResult.explanation}</p><div className="trade-screen-facts"><span>Platform <b>{visualResult.visual.platform ?? "Unidentified"}</b></span><span>Trend / pattern <b>{visualResult.visual.chartTrend} · {visualResult.visual.candlePattern ?? "Unclear"}</b></span><span>Support / resistance <b>{visualResult.visual.support ?? "—"} / {visualResult.visual.resistance ?? "—"}</b></span><span>Open contract <b>{visualResult.visual.visibleOpenContract ?? "None visible"} · API status unverified</b></span></div>{visualResult.visual.indicators.length > 0 && <small>Visible indicators: {visualResult.visual.indicators.join(" · ")}</small>}{visualResult.mismatches.length > 0 && <ul>{visualResult.mismatches.map(item => <li key={item}>{item}</li>)}</ul>}<small>Central market rule: {visualResult.analysis.direction} · risk {visualResult.analysis.risk}. Visual observations cannot authorise or submit a trade.</small></div>}</div></details><details id="trade-analysis" className="terminal-panel trade-ai-panel"><summary className="trade-extra-summary">AI market analysis <span>{tradeDecision}</span></summary><div className="trade-extra-body"><section id="ai-status"><div className="terminal-panel-head"><div><h2><BrainCircuit size={15}/> AI intelligence</h2><p>Live Deriv ticks and historical candles · deterministic rules · not a calibrated model</p></div><span className="unavailable-badge">{status === "connected" ? "LIVE ANALYSIS" : "NO LIVE FEED"}</span></div><div className="trade-ai-metrics"><div><span>TREND · 20 TICKS</span><b>{currentAnalysis.trendBps === null ? "—" : `${currentAnalysis.trendBps.toFixed(2)} bps`}</b></div><div><span>MOMENTUM · 5 TICKS</span><b>{currentAnalysis.momentumBps === null ? "—" : `${currentAnalysis.momentumBps.toFixed(2)} bps`}</b></div><div><span>VOLATILITY</span><b>{currentAnalysis.volatilityBps === null ? "—" : `${currentAnalysis.volatilityBps.toFixed(2)} bps`}</b></div><div><span>SUPPORT / RESISTANCE</span><b>{currentAnalysis.support ?? "—"} / {currentAnalysis.resistance ?? "—"}</b></div><div><span>EMA 9 / 21</span><b>{currentAnalysis.emaFast === null || currentAnalysis.emaSlow === null ? "—" : currentAnalysis.emaFast > currentAnalysis.emaSlow ? "9 above 21" : "9 below 21"}</b></div><div><span>RSI 14</span><b>{currentAnalysis.rsi14 === null ? "—" : currentAnalysis.rsi14.toFixed(1)}</b></div></div><div className="trade-reasons">{currentAnalysis.evidence.length ? currentAnalysis.evidence.slice(0,4).map(reason => <span key={reason}>{reason}</span>) : <span>{currentAnalysis.explanation}</span>}</div></section></div></details><details className="terminal-panel trade-contracts-panel" id="positions"><summary><span>Positions · recent executions · history</span><small>{demoTrades.filter(trade => trade.status === "open").length} open · {demoTrades.length} records</small></summary><div className="trade-contract-list">{demoTrades.length ? demoTrades.slice(0,20).map(trade => { const snapshot = demoContractSnapshots[trade.id]; return <div className="trade-contract-row" key={trade.id}><span className={`history-direction ${trade.direction.toLowerCase()}`}>{trade.direction} · {trade.market_symbol}</span><span>{trade.status === "proposal_ready" ? "QUOTE READY · AWAITING CONFIRMATION" : trade.status === "open" ? snapshot?.status ?? "OPEN · CHECKING DERIV" : trade.status.toUpperCase()}</span><span>{trade.profit_loss !== null ? `${trade.currency} final P/L ${Number(trade.profit_loss).toFixed(2)}` : trade.status === "open" ? snapshot?.profit !== null && snapshot?.profit !== undefined ? `${trade.currency} live P/L ${snapshot.profit.toFixed(2)}${snapshot.currentSpot !== null ? ` · price ${snapshot.currentSpot}` : ""}` : `${trade.currency} ${Number(trade.stake).toFixed(2)} stake · checking Deriv` : `${trade.currency} stake ${Number(trade.stake).toFixed(2)}`}</span><span>{trade.duration_value ? `${trade.duration_value}${trade.duration_unit ?? "m"}` : trade.duration_ticks ? `${trade.duration_ticks} ticks` : "Time unavailable"}{trade.status === "open" ? ` · ${timeRemaining(trade, snapshot)} left` : ""} | {trade.contract_id ? `Contract #${trade.contract_id}` : trade.status === "proposal_ready" ? "Not purchased" : "No contract"}</span>{trade.status === "open" && <><button onClick={async () => { const response = await fetch(`/api/deriv/demo/trades/${trade.id}`, { cache: "no-store" }); if (response.ok) { await loadDemo(); await loadAccount(trade.account_id); } else setDemoError("Deriv status could not be refreshed."); }}>Refresh</button><button disabled={closingTradeId !== null} onClick={() => void closeDemoTrade(trade)}>{closingTradeId === trade.id ? "Closing?" : "Close trade"}</button></>}</div>; }) : <p className="trade-help">No broker-confirmed contracts are recorded for this account yet.</p>}</div></details></div></nav></div>}{derivConnected && <div className="terminal-success-notice">Deriv authorization returned. Verifying your connected account…</div>}{error && <div className="terminal-error">{error}</div>}
        <div className="trade-workspace-grid"><section id="trade-chart" className="terminal-panel trade-chart-panel"><div className="terminal-panel-head"><div><h2>{picked?.displayName ?? "Selected market"}</h2><p>{symbol || "—"} · Deriv OHLC</p></div><div className="trade-chart-price"><b>{last ? last.quote.toLocaleString(undefined, { maximumFractionDigits: 8 }) : "—"}</b><span>{last ? "LIVE PRICE" : "WAITING FOR TICK"}</span></div></div><DerivCandlestickChart symbol={symbol || "market"} timeframe={timeframe} onTimeframeChange={setTimeframe} candles={candles} historyReadyKey={candlesReadyKey} currentPrice={status === "connected" ? last?.quote ?? null : null} demoTrades={chartDemoTrades} automaticDrawings={chartAutomaticDrawings} loading={candlesLoading} error={candlesError}/><div className="trade-chart-foot"><span><i className={status === "connected" ? "is-live" : ""}/> {status === "connected" ? "Deriv market stream connected" : "Market stream reconnecting"}</span><span>{candles.length} real OHLC candles</span></div></section>
            <aside id="trade-order" className="terminal-panel trade-order-panel"><div className="trade-panel-title"><div><span className="terminal-breadcrumb">CONTRACT TYPE</span><h2>Rise / Fall</h2></div><span className="trade-mode-pill">DEMO</span></div><div className="trade-order-fields"><label className="trade-field">Contract time<select value={contractDurationMinutes} onChange={event => setContractDurationMinutes(Number(event.target.value))}>{[1, 2, 5, 10, 15].map(value => <option key={value} value={value}>{value} {value === 1 ? "minute" : "minutes"}</option>)}</select></label><label className="trade-field">Stake ({String(selectedDemoAccount?.currency ?? "currency")})<input type="number" min="0.35" max="100000" step="0.01" value={demoStake} onChange={event => setDemoStake(event.target.value)}/><small>Min 0.35 · Per-trade max {String(selectedDemoAccount?.currency ?? "USD")} {Number(demoRisk.max_stake).toFixed(2)} · Deriv balance and limits also apply.</small></label></div>{openTradesForSelectedMarket.map(trade => <OpenTradeCard key={trade.id} trade={trade} snapshot={demoContractSnapshots[trade.id]} closing={closingTradeId !== null} onClose={() => void closeDemoTrade(trade)}/>)}<details className="trade-order-settings"><summary><Settings2 size={14}/> Trade settings</summary><form key={JSON.stringify(demoRisk)} onSubmit={saveDemoRisk}><label>Maximum stake ({String(selectedDemoAccount?.currency ?? "USD")})<input name="max_stake" type="number" min="0.35" max="100000" step="0.01" defaultValue={demoRisk.max_stake} required/></label><label>Daily loss limit ({String(selectedDemoAccount?.currency ?? "USD")})<input name="daily_loss_limit" type="number" min="0.35" max="1000000" step="0.01" defaultValue={demoRisk.daily_loss_limit} required/></label><label>Maximum drawdown ({String(selectedDemoAccount?.currency ?? "USD")})<input name="max_drawdown" type="number" min="0.35" max="1000000" step="0.01" defaultValue={demoRisk.max_drawdown} required/></label><label>Loss streak limit<input name="max_consecutive_losses" type="number" min="1" max="20" defaultValue={demoRisk.max_consecutive_losses} required/></label><label>Open contract limit<input name="max_open_contracts" type="number" min="1" max="5" defaultValue={demoRisk.max_open_contracts} required/></label><label>Daily trade limit<input name="max_daily_trades" type="number" min="1" max="100" defaultValue={demoRisk.max_daily_trades} required/></label><label>Loss cooldown (seconds)<input name="cooldown_seconds" type="number" min="0" max="86400" defaultValue={demoRisk.cooldown_seconds} required/></label><button type="submit">Save trade settings</button></form></details><button type="button" className="trade-scan-button" onClick={() => void scanMarket()} disabled={scanBusy || !symbol || status !== "connected"}>{scanBusy ? "SCANNING LIVE MARKET..." : `SCAN MARKET ? ${contractDurationMinutes} MIN`}</button>{scanError && <div className="analysis-save-error" role="status">{scanError}</div>}<ScannerReport scan={scanResult?.symbol === symbol && scanResult.timeframe === timeframe && scanResult.durationMinutes === contractDurationMinutes ? scanResult.structure : null} direction={scanResult?.direction ?? "WAIT"} bias={scanResult?.shortTermBias ?? "WAIT"} phase={scanPhase} alert={entryAlert} stake={demoStake} currency={String(selectedDemoAccount?.currency ?? "USD")} duration={contractDurationMinutes} onReview={() => { if (freshScan?.signalId && canRequestScannedTrade) void executeDemo(freshScan.signalId, freshScan.direction === "RISE" ? "RISE" : "FALL"); else setScanError("The entry is no longer fresh or eligible. Rescan and review the current risk checks."); }} onIgnore={() => { ignoredEntryAlertKeyRef.current = currentEntryAlertKeyRef.current; setEntryAlert(false); }}/><div className={`trade-ai-decision ${tradeDecision.toLowerCase()}`}><div><span><Activity size={14}/> AI ENTRY STATUS</span><b>{tradeDecision === "WAIT" && forecastDirection ? `${forecastDirection} ? WAIT` : tradeDecision}</b></div><small className="trade-bias-label">MARKET BIAS ? {forecastDirection ?? "UNCONFIRMED"} ? ENTRY STATUS ? {tradeDecision}</small><p>{tradeDecision === "WAIT" ? forecastDirection ? `${forecastDirection} bias ? ${entryStatusLabel.toLowerCase()}.` : "No confirmed market direction." : `${tradeDecision} setup confirmed for ${contractDurationMinutes} minutes.`}</p><details className="trade-status-details"><summary>Why this status?</summary><p>{tradeExplanation}</p>{plannedEntrySummary && <p>{plannedEntrySummary}</p>}</details>{tradeDecision !== "WAIT" && forecastDirection && freshScan?.structure && <small className="trade-entry-plan">{forecastDirection} entry level {priceLabel(entryLevelPrice)} · selected {contractDurationMinutes}-minute contract settles against its entry price at expiry.</small>}<small>{tradeDecision === "WAIT" ? forecastDirection ? `${forecastDirection} forecast bias · ${entryStatusLabel}` : "No directional bias is confirmed" : `Uncalibrated technical score ${freshScan?.evidenceScore ?? 0}/90 - not probability`}</small><details className="trade-history-details"><summary>Signal history</summary><div className="trade-probability-summary" aria-live="polite">{scanResult?.durationRecommendation ? <span>Best supported current setup: {scanResult.durationRecommendation.direction} ? {scanResult.durationRecommendation.durationMinutes}m ? conservative historical hit rate {(scanResult.durationRecommendation.conservativeHistoricalRate * 100).toFixed(0)}% (n={scanResult.durationRecommendation.sampleCount}); confirm payout value before purchase.</span> : <span>History (minimum 30): RISE {scanResult?.empiricalRates?.RISE.samples ?? 0}/30 | FALL {scanResult?.empiricalRates?.FALL.samples ?? 0}/30</span>}{(["RISE", "FALL"] as const).map(side => { const rate = scanResult?.empiricalRates?.[side]; return <span key={side}>{side} {rate?.calibrated && rate.probability !== null && rate.lowerBound95 !== null ? `${(rate.probability * 100).toFixed(0)}% observed ? 95% lower bound ${(rate.lowerBound95 * 100).toFixed(0)}% ? n=${rate.samples}` : null}</span>; })}</div></details></div>{scanResult?.personalLearning && <details className="trade-personal-learning"><summary>Your history ? RISE {scanResult.personalLearning.RISE.wins}/{scanResult.personalLearning.RISE.samples} ? FALL {scanResult.personalLearning.FALL.wins}/{scanResult.personalLearning.FALL.samples}</summary><small>{scanResult.personalLearning.available ? `Manual journal results for ${symbol}, across all durations. After ${scanResult.personalLearning.minimumSamples} records, a side below 40% is paused.` : "Your journal history could not be loaded for this scan."} Self-reported history is not a probability guarantee.</small></details>}<div className="trade-direction-buttons"><button className="trade-rise-button" disabled={demoBusy || !canRequestScannedTrade || freshScan?.direction !== "RISE"} title={canRequestScannedTrade && freshScan?.direction === "RISE" ? "Verified Rise entry is confirmed" : "Rise order requires a fresh confirmed Rise entry"} onClick={() => requestDemoQuote("RISE")}>{demoBusy ? "PLACING RISE…" : `PLACE RISE · ${contractDurationMinutes} MIN · ${String(selectedDemoAccount?.currency ?? "USD")} ${Number(demoStake).toFixed(2)}`}</button><button className="trade-fall-button" disabled={demoBusy || !canRequestScannedTrade || freshScan?.direction !== "FALL"} title={canRequestScannedTrade && freshScan?.direction === "FALL" ? "Verified Fall entry is confirmed" : "Fall order requires a fresh confirmed Fall entry"} onClick={() => requestDemoQuote("FALL")}>{demoBusy ? "PLACING FALL…" : `PLACE FALL · ${contractDurationMinutes} MIN · ${String(selectedDemoAccount?.currency ?? "USD")} ${Number(demoStake).toFixed(2)}`}</button></div><details id="trade-controls" className="trade-tools-drawer"><summary>Automation &amp; risk controls</summary><div className="trade-auto-controls"><button className="trade-automate-button" type="button" aria-pressed={automationActive} onClick={toggleAutomation}>{automationActive ? "STOP AUTOMATION ? DEMO" : "AUTOMATE INTELLIGENTLY ? DEMO"}</button><div className="trade-worker-status"><span>AUTOMATION ? CURRENT TAB SESSION</span><b>{automationStatus}</b></div><div className="central-system-status"><span>CENTRAL SYSTEM</span><b>{systemStatus.state.replaceAll("_", " ")}</b><small>{systemStatus.detail}</small></div><div className="trade-auto-close"><b>Automatic profit exit - Demo only</b><div><label>Take profit ({String(selectedDemoAccount?.currency ?? "USD")})<input type="number" min="0.01" step="0.01" value={takeProfitAmount} onChange={event => setTakeProfitAmount(event.target.value)} /></label><label className="trade-stop-loss-opt-in"><input type="checkbox" checked={autoStopLossEnabled} onChange={event => setAutoStopLossEnabled(event.target.checked)} /> Enable stop-loss</label><label>Loss limit ({String(selectedDemoAccount?.currency ?? "USD")})<input type="number" min="0.01" step="0.01" value={stopLossAmount} onChange={event => setStopLossAmount(event.target.value)} /></label></div><button type="button" className="trade-ai-close-toggle" aria-pressed={autoCloseEnabled} onClick={toggleAutoClose}>{autoCloseEnabled ? "STOP AI PROFIT EXIT" : "ENABLE AI PROFIT EXIT"}</button><small>AI checks open Demo contracts every 3 seconds and requests a close after the selected positive profit is reached, when Deriv allows a sale. Deriv controls sell availability and the final sale value can change. The Trade page must stay open for monitoring; this cannot guarantee a winning trade.</small></div><button className="trade-risk-stop" type="button" disabled={!selectedDemoAccount || accountStatus !== "connected"} onClick={() => void toggleDemoStop()}>{demoRisk.trading_enabled && !demoRisk.emergency_stop ? "EMERGENCY STOP · DISABLE NEW ORDERS" : "ENABLE MANUAL DEMO ORDERS"}</button></div></details>{demoError && <div className="analysis-save-error">{demoError}</div>}{accountStatus !== "connected" && <a className="connect-deriv-button" href="/api/deriv/oauth/start">Connect Deriv securely</a>}{accountStatus === "connected" && !demoAccounts.length && <p className="trade-help">No verified Demo Options account was returned. Live accounts cannot be selected for orders.</p>}{!freshScan && <p className="trade-help">Automatic scanning starts when the Deriv feed is connected.</p>}</aside></div>

          <footer className="terminal-footer"><span><i/> Prices and OHLC: Deriv · {candles.length} candles loaded</span><span><ShieldCheck size={13}/> Demo only · live orders locked</span></footer>
        </div></section><MobileBottomNav/></main>;
  }

  if (pageMode === "activity") {
    return <main className="terminal-shell activity-shell"><aside className="terminal-sidebar"><Link href="/dashboard" className="terminal-brand"><span className="brand-emblem"><BrandMark/></span><b>PURINE <span>AI TRADER</span><small>THINK. ANALYSE. TRADE.</small></b></Link><nav className="trade-nav" aria-label="Main navigation"><Link href="/dashboard" className="terminal-nav"><Home size={16}/> Dashboard</Link><Link href="/trade" className="terminal-nav"><LineChart size={16}/> Trade</Link><Link href="/activity" className="terminal-nav active"><BriefcaseBusiness size={16}/> Activity</Link><Link href="/settings" className="terminal-nav"><Settings2 size={16}/> Settings</Link></nav><div className="terminal-sidebar-bottom"><div><CircleHelp size={15}/> Demo execution ? Live locked</div><form action={signOutAction}><button><LogOut size={15}/> Sign out</button></form></div></aside><section className="terminal-main"><header className="terminal-header"><div><span className="terminal-breadcrumb">YOUR RECORDS</span><h1>Activity</h1></div><div className="terminal-user"><span>{userLabel}</span><span className="terminal-user-avatar">{userLabel.slice(0,1).toUpperCase()}</span></div></header><div className="terminal-content activity-content"><div className="activity-intro"><p>Broker-confirmed Demo purchases and AI analysis history for {picked?.displayName ?? "your selected market"}.</p><label>Market<select value={symbol} onChange={event => setSymbol(event.target.value)}>{markets.map(market => <option key={market.symbol} value={market.symbol}>{market.displayName}</option>)}</select></label></div><section className="terminal-panel activity-performance"><div><span>Directional accuracy</span><b>{performance.directionalHitRate === null ? "?" : `${(performance.directionalHitRate * 100).toFixed(1)}%`}</b><small>{performance.correctDirectionalSignals} correct of {performance.resolvedDirectionalSignals} resolved signals</small></div><div><span>Confirmed Demo contracts</span><b>{selectedDemoPerformance?.completed_contracts ?? 0}</b><small>Broker-recorded outcomes</small></div><div><span>Realized Demo P/L</span><b>{selectedDemoPerformance ? `${selectedDemoPerformance.currency} ${selectedDemoPerformance.realized_profit_loss.toFixed(2)}` : "?"}</b><small>Settled Deriv contracts</small></div></section><section className="terminal-panel"><div className="terminal-panel-head"><div><h2>Deriv Demo trades</h2><p>Only broker-confirmed purchases appear as trades</p></div><span>{demoTrades.filter(trade => trade.contract_id !== null).length}</span></div><div className="activity-list">{demoTrades.filter(trade => trade.market_symbol === symbol).length ? demoTrades.filter(trade => trade.market_symbol === symbol).map(trade => <article className="activity-row" key={trade.id}><b className={`history-direction ${trade.direction.toLowerCase()}`}>{trade.direction}</b><span>{trade.market_symbol}</span><span>{trade.status.replaceAll("_", " ").toUpperCase()}</span><span>{trade.duration_value ? `${trade.duration_value} ${trade.duration_unit === "s" ? "seconds" : "minutes"}` : trade.duration_ticks ? `${trade.duration_ticks} ticks` : "Time unavailable"}</span><span>{trade.currency} {Number(trade.stake).toFixed(2)}</span><span>{trade.profit_loss === null ? "Outcome pending" : `${trade.currency} ${Number(trade.profit_loss).toFixed(2)}`}</span><small>{trade.contract_id ? `Deriv contract #${trade.contract_id}` : "No confirmed contract ID"} ? {new Date(trade.created_at).toLocaleString()}</small>{trade.status === "open" && <button className="trade-close-activity" disabled={closingTradeId !== null} onClick={() => void closeDemoTrade(trade)}>{closingTradeId === trade.id ? "Closing?" : "Close contract"}</button>}</article>) : <div className="history-empty">No Deriv-confirmed trades for this market yet.</div>}</div></section><section className="terminal-panel"><div className="terminal-panel-head"><div><h2>AI signal history</h2><p>Signals are analysis only and are not trades</p></div></div><div className="activity-list">{signals.filter(signal => signal.market_name === picked?.displayName).length ? signals.filter(signal => signal.market_name === picked?.displayName).map(signal => <article className="activity-row signal-row" key={signal.id}><b className={`history-direction ${signal.direction.toLowerCase()}`}>{signal.direction}</b><span>{signal.risk_level} risk</span><span>{signal.outcome ? `Outcome ${signal.outcome} after ${signal.outcome_horizon_seconds ? `${Math.round(signal.outcome_horizon_seconds / 60)} min` : "10 ticks"}` : "Outcome pending"}</span><span>{signal.direction === "WAIT" ? "No directional score" : `Uncalibrated technical score ${signal.evidence_score}`}</span><small>{new Date(signal.evaluated_at).toLocaleString()} ? Signal only</small><p>{signal.risk_level === "unassessed" ? "Insufficient evidence to assess this signal." : `Uncalibrated technical score only; not probability`}</p></article>) : <div className="history-empty">No signal history for this market yet.</div>}</div></section><section className="terminal-panel"><div className="terminal-panel-head"><div><h2>Learning benchmark</h2><p>Saved historical observations ? not a profitability forecast</p></div><button className="backtest-button" onClick={() => void runBacktest()} disabled={backtestRunning || !symbol}>{backtestRunning ? "Analysing?" : "Run benchmark"}</button></div>{backtestError && <p className="analysis-save-error">{backtestError}</p>}{backtest && <div className="backtest-results"><div><span>Holdout directional accuracy</span><b>{backtest.holdout.directionalHitRate === null ? "?" : `${(backtest.holdout.directionalHitRate * 100).toFixed(1)}%`}</b></div><div><span>Unseen observations</span><b>{backtest.holdout.totalSignals}</b></div><div><span>Selected rules</span><b>{backtest.selectedCandidate}</b></div><div><span>Limitations</span><small>{backtest.limitations[0]}</small></div></div>}</section><section className="terminal-panel"><div className="terminal-panel-head"><div><h2>Journal</h2><p>Your private notes and self-reported records</p></div><span>{journal.length}</span></div><form className="journal-form activity-journal-form" onSubmit={submitJournal}><label>Direction<select name="direction" defaultValue="WAIT"><option>WAIT</option><option>RISE</option><option>FALL</option></select></label><label>Entry type<select name="hypothetical" defaultValue="true"><option value="true">Analysis note</option><option value="false">Manually placed trade</option></select></label><label>Result<select name="result" defaultValue="unresolved"><option value="unresolved">Unresolved</option><option value="win">Win (self-reported)</option><option value="loss">Loss (self-reported)</option><option value="breakeven">Breakeven</option></select></label><label>Related signal<select name="signalId" defaultValue=""><option value="">No linked signal</option>{signals.map(item=><option key={item.id} value={item.id}>{item.direction} ? {new Date(item.evaluated_at).toLocaleString()}</option>)}</select></label><label className="journal-notes-label">Notes<textarea name="notes" required minLength={1} maxLength={1000} placeholder="Add a note?"/></label><div className="journal-submit-row"><span>Private to your account ? {picked?.displayName??symbol}</span><button type="submit" disabled={journalSaving||!symbol}>{journalSaving?"Saving?":"Save note"}</button></div>{journalError&&<div className="analysis-save-error">{journalError}</div>}</form>{journal.length ? <div className="activity-list">{journal.map(entry => <article className="activity-row" key={entry.id}><b className={`history-direction ${entry.direction.toLowerCase()}`}>{entry.direction}</b><span>{entry.hypothetical ? "Analysis note" : "Self-reported trade"}</span><span>{entry.result}</span><span>{new Date(entry.created_at).toLocaleString()}</span><p>{entry.notes}</p></article>)}</div> : <div className="history-empty">No journal entries yet. Add notes from the Trade workspace.</div>}</section></div></section><MobileBottomNav/></main>;
  }

  const accountMode = selectedDemoAccount ? "DEMO" : accounts.some(account => String(account.account_type ?? account.type ?? "").toLowerCase() === "real") ? "LIVE ACCOUNT CONNECTED ? TRADING LOCKED" : "DEMO NOT CONNECTED";
  const latestDashboardSignal = status === "connected" ? signals.find(signal => signal.market_name === picked?.displayName && Date.now() - new Date(signal.evaluated_at).getTime() < 45_000) : undefined;
  const dashboardDecision = latestDashboardSignal?.direction ?? "WAIT";
  const dashboardExplanation = latestDashboardSignal ? latestDashboardSignal.direction === "WAIT" ? "WAIT — NO TRADE. The latest server analysis found no confirmed entry." : "Current verified server analysis; review the Trade workspace for entry and risk conditions." : "WAIT — NO TRADE. No fresh authoritative analysis is available.";
  const lastAnalysisTime = latestDashboardSignal?.evaluated_at ?? null;
  return <main className="terminal-shell dashboard-shell"><aside className="terminal-sidebar"><Link href="/dashboard" className="terminal-brand"><span className="brand-emblem"><BrandMark/></span><b>PURINE <span>AI TRADER</span><small>THINK. ANALYSE. TRADE.</small></b></Link><nav className="trade-nav" aria-label="Main navigation"><Link href="/dashboard" className="terminal-nav active"><Home size={16}/> Dashboard</Link><Link href="/trade" className="terminal-nav"><LineChart size={16}/> Trade</Link><Link href="/activity" className="terminal-nav"><BriefcaseBusiness size={16}/> Activity</Link><Link href="/settings" className="terminal-nav"><Settings2 size={16}/> Settings</Link></nav><div className="terminal-sidebar-bottom"><div><CircleHelp size={15}/> Demo execution ? Live locked</div><form action={signOutAction}><button><LogOut size={15}/> Sign out</button></form></div></aside><section className="terminal-main"><header className="terminal-header"><div><span className="terminal-breadcrumb">PERSONAL WORKSPACE</span><h1>Dashboard</h1></div><div className="terminal-user"><span>{userLabel}</span><span className="terminal-user-avatar">{userLabel.slice(0,1).toUpperCase()}</span></div></header><div className="terminal-content dashboard-content">{derivConnected && <div className="terminal-success-notice">Deriv connected</div>}{error && <div className="terminal-error">{error}</div>}<section className="dashboard-market-toolbar"><label>Market<select value={symbol} onChange={event => { void flushMarketHistory(); setSymbol(event.target.value); }} disabled={!markets.length}>{markets.map(market => <option key={market.symbol} value={market.symbol}>{market.displayName} ? {market.symbol}</option>)}</select></label><span className={`dashboard-feed-status ${status}`}><i/>{status === "connected" ? "Market live" : status === "connecting" ? "Connecting" : "Reconnecting"}</span><span className="dashboard-account-mode">{accountMode}</span></section><section className="dashboard-overview"><div className="dashboard-chart terminal-panel"><div className="terminal-panel-head"><div><h2>{picked?.displayName ?? "Live market"}</h2><p>{symbol || "Select a market"} ? Deriv OHLC</p></div><div className="dashboard-price"><b>{last ? last.quote.toLocaleString(undefined, { maximumFractionDigits: 8 }) : "?"}</b><span>LIVE PRICE</span></div></div><DerivCandlestickChart symbol={symbol || "market"} timeframe={timeframe} onTimeframeChange={setTimeframe} candles={candles} historyReadyKey={candlesReadyKey} currentPrice={status === "connected" ? last?.quote ?? null : null} demoTrades={demoTrades.filter(trade => trade.market_symbol === symbol).map(trade => ({ id: trade.id, signal_id: trade.signal_id, contract_id: trade.contract_id, market_symbol: trade.market_symbol, direction: trade.direction, status: trade.status, opened_at: trade.opened_at, closed_at: trade.closed_at }))} loading={candlesLoading} error={candlesError}/><div className="dashboard-chart-foot">Deriv live candles ? {candles.length} bars</div></div><aside className="dashboard-side"><section className="terminal-panel dashboard-account"><div className="terminal-panel-head"><div><h2>Deriv account</h2><p>{accountStatus === "connected" ? `${accountMode} account` : "Connect to view balance"}</p></div><i className={`account-dot ${accountStatus}`}/></div>{selectedDemoAccount ? <><strong>{String(selectedDemoAccount.account_name ?? selectedDemoAccount.loginid ?? selectedDemoAccount.account_id)}</strong><b className="dashboard-balance">{typeof selectedDemoAccount.balance === "number" ? `${String(selectedDemoAccount.currency ?? "")} ${selectedDemoAccount.balance.toLocaleString()}` : "Balance unavailable"}</b><label className="dashboard-account-select">Demo account<select aria-label="Demo account" value={selectedDemoAccountId} onChange={event => selectDemoAccount(event.target.value)}>{demoAccounts.map(account => <option key={String(account.account_id)} value={String(account.account_id)}>{String(account.account_name ?? account.loginid ?? account.account_id)} ? {String(account.currency ?? "")}</option>)}</select></label></> : <div className="dashboard-connect">{accountStatus === "connected" ? <span>Connect a verified Demo account to trade.</span> : <a href="/api/deriv/oauth/start" className="connect-deriv-button">Connect Deriv</a>}</div>}<div className="dashboard-account-foot"><span>Connection</span><b className={accountStatus}>{accountStatus === "connected" ? "Connected" : accountStatus === "checking" ? "Checking" : "Not connected"}</b></div></section><section className={`terminal-panel dashboard-ai ${dashboardDecision.toLowerCase()}`}><div className="dashboard-ai-kicker"><BrainCircuit size={15}/> AI MARKET ANALYSIS</div><strong className="dashboard-decision">{dashboardDecision}</strong><p>{dashboardExplanation}</p><div className="dashboard-ai-summary"><span>Trend <b>{currentAnalysis.structure.toLowerCase()}</b></span><span>Market check <b className={ticks.length >= 40 && candles.length >= 30 ? "verified" : "unknown"}>{ticks.length >= 40 && candles.length >= 30 ? "Verified" : "Gathering data"}</b></span></div><small>{lastAnalysisTime ? `Last signal ${new Date(lastAnalysisTime).toLocaleTimeString()}` : "Waiting for enough verified market data"}</small><Link href="/trade" className="dashboard-primary-link">Open Trade</Link></section><section className="terminal-panel dashboard-automation"><div><b>AI Automation</b><span>{automationActive ? automationStatus : "Stopped ? Demo only"}</span></div><Link href="/trade">Manage on Trade page</Link><small>Runs only in an armed current Trade page session.</small></section></aside></section></div></section><MobileBottomNav/></main>;
}
