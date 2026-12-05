"use client";

import { useEffect, useRef, useState } from "react";
import { Expand, Pencil, Trash2 } from "lucide-react";
import type { CandlestickData, IChartApi, IPriceLine, ISeriesApi, SeriesMarker, Time } from "lightweight-charts";

export type Candle = CandlestickData<Time>;
export type ChartSignal = { id: string; direction: "RISE" | "FALL" | "WAIT"; evaluated_at: string };
export type ChartDemoTrade = { id: string; signal_id: string; contract_id: number | null; market_symbol: string; direction: "RISE" | "FALL"; status: string; opened_at: string | null; closed_at: string | null };
export type CandleTimeframe = 60 | 300 | 900 | 1800 | 3600;

const timeframeLabels: Record<CandleTimeframe, string> = { 60: "1m", 300: "5m", 900: "15m", 1800: "30m", 3600: "1h" };

type Props = {
  symbol: string;
  timeframe: CandleTimeframe;
  onTimeframeChange: (timeframe: CandleTimeframe) => void;
  candles: Candle[];
  historyReadyKey: string;
  currentPrice: number | null;
  signals: ChartSignal[];
  demoTrades: ChartDemoTrade[];
  loading: boolean;
  error: string;
  analysis: { direction: "RISE" | "FALL" | "WAIT"; risk: string; trendBps: number | null; momentumBps: number | null; support: number | null; resistance: number | null };
};

export function DerivCandlestickChart({ symbol, timeframe, onTimeframeChange, candles, historyReadyKey, currentPrice, signals, demoTrades, loading, error, analysis }: Props) {
  const [chartError, setChartError] = useState("");
  const [showEma, setShowEma] = useState(false);
  const [drawingLevel, setDrawingLevel] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const emaSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const appliedKeyRef = useRef("");
  const fittedKeyRef = useRef("");
  const previousRef = useRef<Candle[]>([]);
  const markersRef = useRef<{ setMarkers: (markers: SeriesMarker<Time>[]) => void } | null>(null);
  const currentPriceLineRef = useRef<IPriceLine | null>(null);
  const analysisLinesRef = useRef<IPriceLine[]>([]);
  const userLinesRef = useRef<IPriceLine[]>([]);
  const drawingLevelRef = useRef(false);
  useEffect(() => { drawingLevelRef.current = drawingLevel; }, [drawingLevel]);

  useEffect(() => {
    let disposed = false;
    let resizeObserver: ResizeObserver | null = null;
    setChartError("");
    void import("lightweight-charts").then(({ createChart, CandlestickSeries, LineSeries, createSeriesMarkers }) => {
      if (disposed || !hostRef.current) return;
      const host = hostRef.current;
      const chart = createChart(host, {
        width: host.clientWidth,
        height: Math.max(280, host.clientHeight || Math.min(480, Math.round(host.clientWidth * 0.54))),
        layout: { background: { color: "#0c1116" }, textColor: "#83909b", attributionLogo: true },
        grid: { vertLines: { color: "#1c2730" }, horzLines: { color: "#1c2730" } },
        crosshair: { mode: 0, vertLine: { color: "#d6b568", labelBackgroundColor: "#8b6b2e" }, horzLine: { color: "#d6b568", labelBackgroundColor: "#8b6b2e" } },
        rightPriceScale: { borderColor: "#26313a", autoScale: true },
        timeScale: { borderColor: "#26313a", timeVisible: true, secondsVisible: timeframe === 60, rightOffset: 6, barSpacing: 8 },
        handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
        handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true },
      });
      const series = chart.addSeries(CandlestickSeries, {
        upColor: "#28bd83", downColor: "#e35b5b", borderUpColor: "#28bd83", borderDownColor: "#e35b5b",
        wickUpColor: "#28bd83", wickDownColor: "#e35b5b", priceLineVisible: true, lastValueVisible: true,
      });
      const emaSeries = chart.addSeries(LineSeries, { color: "#d6b568", lineWidth: 2, lastValueVisible: false, priceLineVisible: false, visible: showEma });
      chartRef.current = chart;
      seriesRef.current = series;
      emaSeriesRef.current = emaSeries;
      markersRef.current = createSeriesMarkers(series, []);
      chart.subscribeClick(param => {
        if (!drawingLevelRef.current || !param.point || !seriesRef.current) return;
        const price = seriesRef.current.coordinateToPrice(param.point.y);
        if (price === null || !Number.isFinite(price)) return;
        userLinesRef.current.push(seriesRef.current.createPriceLine({ price, color: "#c9a958", lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: "DRAWN LEVEL" }));
        drawingLevelRef.current = false;
        setDrawingLevel(false);
      });
      resizeObserver = new ResizeObserver(entries => {
        const bounds = entries[0]?.contentRect;
        const width = bounds?.width;
        const height = bounds?.height;
        if (width && chartRef.current) chartRef.current.applyOptions({ width, height: Math.max(280, height || Math.min(480, Math.round(width * 0.54))) });
      });
      resizeObserver.observe(host);
    }).catch(() => { if (!disposed) setChartError("The interactive chart could not be initialized in this browser."); });
    return () => { disposed = true; resizeObserver?.disconnect(); chartRef.current?.remove(); chartRef.current = null; seriesRef.current = null; emaSeriesRef.current = null; markersRef.current = null; currentPriceLineRef.current = null; analysisLinesRef.current = []; userLinesRef.current = []; previousRef.current = []; appliedKeyRef.current = ""; };
  }, [timeframe]);

  useEffect(() => {
    const line = emaSeriesRef.current;
    if (!line) return;
    line.applyOptions({ visible: showEma });
    if (!showEma || !candles.length) { line.setData([]); return; }
    const alpha = 2 / 10;
    let value = candles[0].close;
    line.setData(candles.map(candle => {
      value = alpha * candle.close + (1 - alpha) * value;
      return { time: candle.time, value };
    }));
  }, [candles, showEma]);

  useEffect(() => {
    const onFullscreenChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  const toggleFullscreen = async () => {
    const element = hostRef.current?.closest(".candle-chart-wrap");
    if (!element) return;
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await element.requestFullscreen();
    } catch { setChartError("Fullscreen is not available in this browser."); }
  };

  const clearDrawnLevels = () => {
    const series = seriesRef.current;
    if (series) for (const line of userLinesRef.current) series.removePriceLine(line);
    userLinesRef.current = [];
  };

  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    const key = `${symbol}:${timeframe}`;
    const keyChanged = appliedKeyRef.current !== key;
    const previous = previousRef.current;
    if (keyChanged) {
      series.setData(candles);
      appliedKeyRef.current = key;
      previousRef.current = candles;
    } else if (!candles.length) {
      if (previous.length) series.setData([]);
      previousRef.current = [];
    } else {
      const isPrefix = previous.length <= candles.length && previous.every((item, index) => Number(item.time) === Number(candles[index]?.time));
      if (!isPrefix) {
        const range = fittedKeyRef.current === key ? chartRef.current?.timeScale().getVisibleLogicalRange() : null;
        series.setData(candles);
        if (range) {
          try { chartRef.current?.timeScale().setVisibleLogicalRange(range); } catch { /* The refreshed data may no longer cover the old viewport. */ }
        }
      } else if (previous.length === 0) {
        series.setData(candles);
      } else if (candles.length > previous.length) {
        for (const candle of candles.slice(previous.length)) series.update(candle);
      } else {
        series.update(candles[candles.length - 1]);
      }
      previousRef.current = candles;
    }
    if (historyReadyKey === key && candles.length && (keyChanged || fittedKeyRef.current !== key)) {
      chartRef.current?.timeScale().fitContent();
      fittedKeyRef.current = key;
    }
  }, [symbol, timeframe, candles, historyReadyKey]);

  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    if (currentPrice === null || !Number.isFinite(currentPrice)) {
      if (currentPriceLineRef.current) series.removePriceLine(currentPriceLineRef.current);
      currentPriceLineRef.current = null;
    } else {
      if (currentPriceLineRef.current) currentPriceLineRef.current.applyOptions({ price: currentPrice });
      else currentPriceLineRef.current = series.createPriceLine({ price: currentPrice, color: "#d6b568", lineStyle: 2, lineWidth: 1, axisLabelVisible: true, title: "LIVE" });
    }
  }, [currentPrice]);

  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    for (const line of analysisLinesRef.current) series.removePriceLine(line);
    analysisLinesRef.current = [];
    if (analysis.support !== null) analysisLinesRef.current.push(series.createPriceLine({ price: analysis.support, color: "#5b9d8e", lineStyle: 2, lineWidth: 1, axisLabelVisible: true, title: "40-tick support" }));
    if (analysis.resistance !== null) analysisLinesRef.current.push(series.createPriceLine({ price: analysis.resistance, color: "#bd8275", lineStyle: 2, lineWidth: 1, axisLabelVisible: true, title: "40-tick resistance" }));
  }, [analysis.support, analysis.resistance, candles]);

  useEffect(() => {
    const byTime = new Map<number, Candle>();
    for (const candle of candles) byTime.set(Number(candle.time), candle);
    const markers: SeriesMarker<Time>[] = signals.flatMap(signal => {
      const epoch = Math.floor(new Date(signal.evaluated_at).getTime() / 1000);
      if (!Number.isFinite(epoch)) return [];
      const bucket = Math.floor(epoch / timeframe) * timeframe;
      const candle = byTime.get(bucket);
      if (!candle) return [];
      return [{ id: `signal:${signal.id}`, time: candle.time, position: signal.direction === "RISE" ? "belowBar" : signal.direction === "FALL" ? "aboveBar" : "inBar", color: signal.direction === "RISE" ? "#28bd83" : signal.direction === "FALL" ? "#e35b5b" : "#9aa5ae", shape: signal.direction === "RISE" ? "arrowUp" : signal.direction === "FALL" ? "arrowDown" : "circle", text: `AI ${signal.direction} · ${signal.id.slice(0, 8)}` } as SeriesMarker<Time>];
    });
    for (const trade of demoTrades) {
      if (trade.contract_id === null) continue;
      for (const [stamp, text, color, markerId] of [
        ...(trade.opened_at ? [[trade.opened_at, `DERIV DEMO ENTRY #${trade.contract_id}`, "#d6b568", `${trade.id}:entry`]] : []),
        ...(trade.closed_at ? [[trade.closed_at, `DERIV DEMO ${trade.status.toUpperCase()} #${trade.contract_id}`, trade.status === "won" ? "#28bd83" : trade.status === "lost" ? "#e35b5b" : "#8c98a0", `${trade.id}:settlement`]] : []),
      ] as [string, string, string, string][]) {
        const epoch = Math.floor(new Date(stamp).getTime() / 1000);
        if (!Number.isFinite(epoch)) continue;
        const candle = byTime.get(Math.floor(epoch / timeframe) * timeframe);
        if (candle) markers.push({ id: markerId, time: candle.time, position: trade.direction === "RISE" ? "belowBar" : "aboveBar", color, shape: trade.direction === "RISE" ? "arrowUp" : "arrowDown", text } as SeriesMarker<Time>);
      }
    }
    markersRef.current?.setMarkers(markers.sort((a, b) => Number(a.time) - Number(b.time)));
  }, [candles, signals, demoTrades, timeframe]);

  return <div className="candle-chart-wrap">
    <div className="candle-chart-toolbar">
      <div className="candle-timeframes" aria-label="Chart timeframe">{(Object.keys(timeframeLabels).map(Number) as CandleTimeframe[]).map(value => <button key={value} type="button" className={timeframe === value ? "active" : ""} onClick={() => onTimeframeChange(value)}>{timeframeLabels[value]}</button>)}</div>
      <div className="candle-chart-tools"><button type="button" className={showEma ? "active" : ""} aria-pressed={showEma} onClick={() => setShowEma(value => !value)}>EMA 9</button><button type="button" className={drawingLevel ? "active" : ""} aria-pressed={drawingLevel} onClick={() => setDrawingLevel(value => !value)}><Pencil size={11}/> {drawingLevel ? "Click chart…" : "Draw level"}</button><button type="button" onClick={clearDrawnLevels} aria-label="Clear drawn levels"><Trash2 size={11}/></button><button type="button" onClick={() => void toggleFullscreen()} aria-label={fullscreen ? "Exit fullscreen chart" : "Fullscreen chart"}><Expand size={12}/> {fullscreen ? "Exit" : "Fullscreen"}</button><span className="candle-chart-source">Deriv OHLC · {candles.length ? `${candles.length} bars` : "history loading"}</span></div>
    </div>
    <div className="candle-ai-strip"><b className={`candle-ai-direction ${analysis.direction.toLowerCase()}`}>AI {analysis.direction}</b><span>20-tick trend {analysis.trendBps === null ? "—" : `${analysis.trendBps.toFixed(2)} bps`}</span><span>5-tick momentum {analysis.momentumBps === null ? "—" : `${analysis.momentumBps.toFixed(2)} bps`}</span><span>Risk {analysis.risk}</span></div>
    <div ref={hostRef} className="candlestick-chart" aria-label={`${symbol} ${timeframeLabels[timeframe]} candlestick chart`} />
    {(loading || error || chartError) && <div className={`candle-chart-message ${error || chartError ? "error" : ""}`}>{error || chartError || `Loading ${timeframeLabels[timeframe]} OHLC history from Deriv…`}</div>}
    {!loading && !error && !chartError && candles.length === 0 && <div className="candle-chart-message">No historical candles were returned for this market and timeframe.</div>}
    <div className="candle-chart-credit">Charting by <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">TradingView Lightweight Charts™</a>. Prices and candles are supplied by Deriv.</div>
  </div>;
}
