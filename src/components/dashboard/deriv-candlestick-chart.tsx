"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUpRight, Circle, Eye, EyeOff, Expand, Lock, MousePointer2, Redo2, Ruler, Shapes, Square, Target, Trash2, Triangle, Undo2, Unlock, Minus, Palette } from "lucide-react";
import type { CandlestickData, IChartApi, IPriceLine, ISeriesApi, SeriesMarker, Time, UTCTimestamp } from "lightweight-charts";
import { ChartDrawingPrimitive } from "@/components/dashboard/chart-drawing-primitive";
import { DRAWING_GROUPS, DRAWING_LABELS, drawingPointCount, type ChartDrawing, type DrawingAnchor, type DrawingLineStyle, type DrawingTool } from "@/lib/chart/drawings";

export type Candle = CandlestickData<Time>;
export type ChartDemoTrade = { id: string; signal_id: string; contract_id: number | null; market_symbol: string; direction: "RISE" | "FALL"; status: string; opened_at: string | null; closed_at: string | null };
export type CandleTimeframe = 60 | 300 | 900 | 1800 | 3600;

const timeframeLabels: Record<CandleTimeframe, string> = { 60: "1m", 300: "5m", 900: "15m", 1800: "30m", 3600: "1h" };
function timeEpoch(time: Time | null | undefined) {
  if (typeof time === "number") return Number.isFinite(time) ? time : null;
  if (typeof time === "string") { const value = Date.parse(time); return Number.isFinite(value) ? Math.floor(value / 1000) : null; }
  if (time && typeof time === "object" && "year" in time) { const value = Date.parse(`${time.year}-${String(time.month).padStart(2, "0")}-${String(time.day).padStart(2, "0")}T00:00:00Z`); return Number.isFinite(value) ? Math.floor(value / 1000) : null; }
  return null;
}

type Props = {
  symbol: string;
  timeframe: CandleTimeframe;
  onTimeframeChange: (timeframe: CandleTimeframe) => void;
  candles: Candle[];
  historyReadyKey: string;
  currentPrice: number | null;
  demoTrades: ChartDemoTrade[];
  automaticDrawings?: ChartDrawing[];
  loading: boolean;
  error: string;
};

export function DerivCandlestickChart({ symbol, timeframe, onTimeframeChange, candles, historyReadyKey, currentPrice, demoTrades, automaticDrawings = [], loading, error }: Props) {
  const [chartError, setChartError] = useState("");
  const [showEma, setShowEma] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [drawings, setDrawings] = useState<ChartDrawing[]>([]);
  const [drawingsReadyKey, setDrawingsReadyKey] = useState("");
  const [activeTool, setActiveTool] = useState<DrawingTool | null>(null);
  const [pendingAnchors, setPendingAnchors] = useState<DrawingAnchor[]>([]);
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null);
  const [drawingsHidden, setDrawingsHidden] = useState(false);
  const [drawingColor, setDrawingColor] = useState("#d6b568");
  const [drawingWidth, setDrawingWidth] = useState<1 | 2 | 3 | 4>(2);
  const [drawingLineStyle, setDrawingLineStyle] = useState<DrawingLineStyle>("solid");
  const [drawingSaveStatus, setDrawingSaveStatus] = useState("Loading saved drawings");
  const hostRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const emaSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const appliedKeyRef = useRef("");
  const fittedKeyRef = useRef("");
  const previousRef = useRef<Candle[]>([]);
  const markersRef = useRef<{ setMarkers: (markers: SeriesMarker<Time>[]) => void } | null>(null);
  const currentPriceLineRef = useRef<IPriceLine | null>(null);
  const drawingsRef = useRef<ChartDrawing[]>([]);
  const activeToolRef = useRef<DrawingTool | null>(null);
  const pendingAnchorsRef = useRef<DrawingAnchor[]>([]);
  const primitiveRef = useRef<ChartDrawingPrimitive | null>(null);
  const selectedDrawingIdRef = useRef<string | null>(null);
  const colorRef = useRef(drawingColor);
  const widthRef = useRef<1 | 2 | 3 | 4>(drawingWidth);
  const lineStyleRef = useRef<DrawingLineStyle>(drawingLineStyle);
  const undoRef = useRef<ChartDrawing[][]>([]);
  const redoRef = useRef<ChartDrawing[][]>([]);
  const dragRef = useRef<{ id: string; original: ChartDrawing[]; epoch: number; price: number; anchorIndex: number | null } | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => { activeToolRef.current = activeTool; }, [activeTool]);
  useEffect(() => { pendingAnchorsRef.current = pendingAnchors; }, [pendingAnchors]);
  useEffect(() => { selectedDrawingIdRef.current = selectedDrawingId; primitiveRef.current?.setSelected(selectedDrawingId); }, [selectedDrawingId]);
  useEffect(() => { colorRef.current = drawingColor; }, [drawingColor]);
  useEffect(() => { widthRef.current = drawingWidth; }, [drawingWidth]);
  useEffect(() => { lineStyleRef.current = drawingLineStyle; }, [drawingLineStyle]);

  const replaceDrawings = (next: ChartDrawing[], recordHistory = true) => {
    if (recordHistory) { undoRef.current = [...undoRef.current.slice(-49), drawingsRef.current.map(item => structuredClone(item))]; redoRef.current = []; }
    drawingsRef.current = next;
    setDrawings(next);
    primitiveRef.current?.setDrawings(next);
  };

  const chooseTool = (tool: DrawingTool | null) => {
    activeToolRef.current = tool;
    setActiveTool(tool);
    pendingAnchorsRef.current = [];
    setPendingAnchors([]);
    primitiveRef.current?.setPreview(null);
    if (!tool) setSelectedDrawingId(null);
  };

  const undoDrawing = () => {
    const previous = undoRef.current.pop();
    if (!previous) return;
    redoRef.current.push(drawingsRef.current.map(item => structuredClone(item)));
    replaceDrawings(previous, false);
  };

  const redoDrawing = () => {
    const next = redoRef.current.pop();
    if (!next) return;
    undoRef.current.push(drawingsRef.current.map(item => structuredClone(item)));
    replaceDrawings(next, false);
  };

  const selectedDrawing = drawings.find(item => item.id === selectedDrawingId) ?? null;
  const updateSelected = (patch: Partial<ChartDrawing>) => {
    if (!selectedDrawingId) return;
    replaceDrawings(drawingsRef.current.map(item => item.id === selectedDrawingId ? { ...item, ...patch } : item));
  };

  useEffect(() => { primitiveRef.current?.setDrawings(drawings); }, [drawings]);
  useEffect(() => { primitiveRef.current?.setAutomaticDrawings(automaticDrawings); }, [automaticDrawings]);
  useEffect(() => { primitiveRef.current?.setVisible(!drawingsHidden); }, [drawingsHidden]);

  useEffect(() => {
    let cancelled = false;
    setDrawingsReadyKey("");
    setDrawingSaveStatus("Loading saved drawings");
    setSelectedDrawingId(null);
    drawingsRef.current = [];
    setDrawings([]);
    primitiveRef.current?.setDrawings([]);
    undoRef.current = []; redoRef.current = [];
    fetch(`/api/chart/drawings?symbol=${encodeURIComponent(symbol)}`, { cache: "no-store" }).then(async response => {
      const result = await response.json() as { drawings?: ChartDrawing[]; error?: string };
      if (!response.ok) throw new Error(result.error ?? "Saved drawings could not be loaded.");
      if (cancelled) return;
      // Remove legacy scanner overlays from saved chart state. Live AI entry
      // levels are supplied separately as one stable, signal-scoped drawing.
      const saved = Array.isArray(result.drawings) ? result.drawings.filter(drawing => !drawing.id.startsWith("scan-")) : [];
      drawingsRef.current = saved;
      setDrawings(saved);
      setDrawingsReadyKey(symbol);
      setDrawingSaveStatus("Drawings saved to your account");
    }).catch(error => { if (!cancelled) { drawingsRef.current = []; setDrawings([]); setDrawingsReadyKey(symbol); setDrawingSaveStatus(error instanceof Error ? error.message : "Drawing storage is unavailable"); } });
    return () => { cancelled = true; };
  }, [symbol]);

  useEffect(() => {
    if (drawingsReadyKey !== symbol) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(async () => {
      try {
        const response = await fetch(`/api/chart/drawings?symbol=${encodeURIComponent(symbol)}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(drawings) });
        const result = await response.json() as { error?: string };
        if (!response.ok) throw new Error(result.error ?? "Drawings could not be saved.");
        setDrawingSaveStatus("Drawings saved to your account");
      } catch (error) { setDrawingSaveStatus(error instanceof Error ? error.message : "Drawing save failed"); }
    }, 500);
    return () => { if (saveTimerRef.current) clearTimeout(saveTimerRef.current); };
  }, [drawings, drawingsReadyKey, symbol]);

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
        wickUpColor: "#28bd83", wickDownColor: "#e35b5b", priceLineVisible: true, lastValueVisible: false,
      });
      const emaSeries = chart.addSeries(LineSeries, { color: "#d6b568", lineWidth: 2, lastValueVisible: false, priceLineVisible: false, visible: showEma });
      chartRef.current = chart;
      seriesRef.current = series;
      emaSeriesRef.current = emaSeries;
      markersRef.current = createSeriesMarkers(series, []);
      const primitive = new ChartDrawingPrimitive();
      series.attachPrimitive(primitive);
      primitiveRef.current = primitive;
      primitive.setDrawings(drawingsRef.current);
      primitive.setAutomaticDrawings(automaticDrawings);
      primitive.setVisible(!drawingsHidden);

      chart.subscribeClick(param => {
        if (!param.point) return;
        const active = activeToolRef.current;
        if (active) {
          const time = param.time ?? chart.timeScale().coordinateToTime(param.point.x);
          const epoch = timeEpoch(time);
          const price = series.coordinateToPrice(param.point.y);
          if (epoch === null || price === null || !Number.isFinite(price)) return;
          const anchor: DrawingAnchor = { epoch, price };
          const nextAnchors = [...pendingAnchorsRef.current, anchor];
          const needed = drawingPointCount(active);
          if (nextAnchors.length >= needed) {
            const drawing: ChartDrawing = { id: crypto.randomUUID(), tool: active, anchors: nextAnchors, color: colorRef.current, width: widthRef.current, lineStyle: lineStyleRef.current, locked: false };
            replaceDrawings([...drawingsRef.current, drawing]);
            setSelectedDrawingId(drawing.id);
            selectedDrawingIdRef.current = drawing.id;
            pendingAnchorsRef.current = []; setPendingAnchors([]); primitive.setPreview(null);
          } else {
            pendingAnchorsRef.current = nextAnchors; setPendingAnchors(nextAnchors);
          }
          return;
        }
        const hit = primitive.findDrawingAt(param.point);
        setSelectedDrawingId(hit);
        selectedDrawingIdRef.current = hit;
        primitive.setSelected(hit);
      });

      chart.subscribeCrosshairMove(param => {
        const active = activeToolRef.current, anchors = pendingAnchorsRef.current;
        if (!active || !anchors.length || !param.point) { primitive.setPreview(null); return; }
        const time = param.time ?? chart.timeScale().coordinateToTime(param.point.x);
        const epoch = timeEpoch(time), price = series.coordinateToPrice(param.point.y);
        if (epoch === null || price === null) return;
        primitive.setPreview({ id: "drawing-preview", tool: active, anchors: [...anchors, { epoch, price }], color: colorRef.current, width: widthRef.current, lineStyle: lineStyleRef.current, locked: true });
      });

      const pointerPoint = (event: PointerEvent) => { const bounds = host.getBoundingClientRect(); return { x: event.clientX - bounds.left, y: event.clientY - bounds.top }; };
      const onPointerDown = (event: PointerEvent) => {
        if (activeToolRef.current || event.button !== 0) return;
        const point = pointerPoint(event), id = primitive.findDrawingAt(point);
        if (!id) return;
        event.stopPropagation();
        const drawing = drawingsRef.current.find(item => item.id === id);
        const time = chart.timeScale().coordinateToTime(point.x), epoch = timeEpoch(time), price = series.coordinateToPrice(point.y);
        setSelectedDrawingId(id); selectedDrawingIdRef.current = id; primitive.setSelected(id);
        if (!drawing || drawing.locked || epoch === null || price === null) return;
        const anchorIndex = drawing.anchors.findIndex(anchor => {
          const x = chart.timeScale().timeToCoordinate(anchor.epoch as UTCTimestamp), y = series.priceToCoordinate(anchor.price);
          return x !== null && y !== null && Math.hypot(point.x - x, point.y - y) <= 10;
        });
        dragRef.current = { id, original: drawingsRef.current.map(item => structuredClone(item)), epoch, price, anchorIndex: anchorIndex >= 0 ? anchorIndex : null };
        host.setPointerCapture(event.pointerId);
        event.preventDefault();
      };
      const onPointerMove = (event: PointerEvent) => {
        const drag = dragRef.current;
        if (!drag) return;
        const point = pointerPoint(event), epoch = timeEpoch(chart.timeScale().coordinateToTime(point.x)), price = series.coordinateToPrice(point.y);
        if (epoch === null || price === null) return;
        const shiftTime = epoch - drag.epoch, shiftPrice = price - drag.price;
        replaceDrawings(drag.original.map(item => item.id === drag.id ? { ...item, anchors: item.anchors.map((anchor, index) => drag.anchorIndex === null || drag.anchorIndex === index ? { epoch: anchor.epoch + shiftTime, price: anchor.price + shiftPrice } : anchor) } : item), false);
        event.preventDefault(); event.stopPropagation();
      };
      const onPointerUp = (event: PointerEvent) => {
        const drag = dragRef.current;
        if (!drag) return;
        event.stopPropagation();
        undoRef.current = [...undoRef.current.slice(-49), drag.original]; redoRef.current = []; dragRef.current = null;
      };
      host.addEventListener("pointerdown", onPointerDown, true);
      host.addEventListener("pointermove", onPointerMove, true);
      host.addEventListener("pointerup", onPointerUp, true);
      host.addEventListener("pointercancel", onPointerUp, true);
      resizeObserver = new ResizeObserver(entries => {
        const bounds = entries[0]?.contentRect;
        const width = bounds?.width;
        const height = bounds?.height;
        if (width && chartRef.current) chartRef.current.applyOptions({ width, height: Math.max(280, height || Math.min(480, Math.round(width * 0.54))) });
      });
      resizeObserver.observe(host);
      host.dataset.drawingCleanup = "attached";
      (host as HTMLDivElement & { __drawingCleanup?: () => void }).__drawingCleanup = () => {
        host.removeEventListener("pointerdown", onPointerDown, true); host.removeEventListener("pointermove", onPointerMove, true);
        host.removeEventListener("pointerup", onPointerUp, true); host.removeEventListener("pointercancel", onPointerUp, true);
      };
    }).catch(() => { if (!disposed) setChartError("The interactive chart could not be initialized in this browser."); });
    return () => { disposed = true; resizeObserver?.disconnect(); (hostRef.current as (HTMLDivElement & { __drawingCleanup?: () => void }) | null)?.__drawingCleanup?.(); chartRef.current?.remove(); chartRef.current = null; seriesRef.current = null; emaSeriesRef.current = null; markersRef.current = null; currentPriceLineRef.current = null; primitiveRef.current = null; previousRef.current = []; appliedKeyRef.current = ""; };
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
    const byTime = new Map<number, Candle>();
    for (const candle of candles) byTime.set(Number(candle.time), candle);
    const markers: SeriesMarker<Time>[] = [];
    const marketTrades = demoTrades.filter(trade => trade.market_symbol === symbol && trade.contract_id !== null).sort((a, b) => Date.parse(b.opened_at ?? b.closed_at ?? "") - Date.parse(a.opened_at ?? a.closed_at ?? ""));
    const visibleTrades = [...marketTrades.filter(trade => trade.status === "open").slice(0, 1), ...marketTrades.filter(trade => trade.status !== "open").slice(0, 1)];
    for (const trade of visibleTrades) {
      if (trade.contract_id === null) continue;
      for (const [stamp, text, color, markerId] of [
        ...(trade.opened_at ? [[trade.opened_at, `${trade.direction} ENTRY`, "#d6b568", `${trade.id}:entry`]] : []),
        ...(trade.closed_at ? [[trade.closed_at, `${trade.direction} ${trade.status.toUpperCase()}`, trade.status === "won" ? "#28bd83" : trade.status === "lost" ? "#e35b5b" : "#8c98a0", `${trade.id}:settlement`]] : []),
      ] as [string, string, string, string][]) {
        const epoch = Math.floor(new Date(stamp).getTime() / 1000);
        if (!Number.isFinite(epoch)) continue;
        const candle = byTime.get(Math.floor(epoch / timeframe) * timeframe);
        if (candle) markers.push({ id: markerId, time: candle.time, position: trade.direction === "RISE" ? "belowBar" : "aboveBar", color, shape: trade.direction === "RISE" ? "arrowUp" : "arrowDown", text } as SeriesMarker<Time>);
      }
    }
    markersRef.current?.setMarkers(markers.sort((a, b) => Number(a.time) - Number(b.time)));
  }, [candles, demoTrades, timeframe]);

  return <div className="candle-chart-wrap">
    <div className="candle-chart-toolbar">
      <div className="candle-timeframes" aria-label="Chart timeframe">{(Object.keys(timeframeLabels).map(Number) as CandleTimeframe[]).map(value => <button key={value} type="button" className={timeframe === value ? "active" : ""} onClick={() => onTimeframeChange(value)}>{timeframeLabels[value]}</button>)}</div>
      <div className="candle-chart-tools">
        <button type="button" title="Cursor / select and drag drawings" aria-pressed={!activeTool} className={!activeTool ? "active" : ""} onClick={() => chooseTool(null)}><MousePointer2 size={12}/> Cursor</button>
        {DRAWING_GROUPS.map(group => <details className="drawing-tool-group" key={group.label}><summary title={group.label}>{group.label === "Lines" ? <Minus size={12}/> : group.label === "Shapes" ? <Shapes size={12}/> : group.label === "Annotations" ? <Target size={12}/> : <Ruler size={12}/>} {group.label}</summary><div className="drawing-tool-menu">{group.tools.map(tool => { const Icon = tool === "circle" || tool === "ellipse" ? Circle : tool === "triangle" ? Triangle : ["rectangle", "horizontal_zone", "entry_zone", "price_time_range", "date_range", "price_range"].includes(tool) ? Square : tool === "long_position" ? ArrowUpRight : tool === "short_position" ? ArrowDown : tool === "ruler" ? Ruler : tool.includes("level") || tool.includes("zone") || tool.includes("target") ? Target : Minus; return <button type="button" key={tool} title={DRAWING_LABELS[tool]} aria-pressed={activeTool === tool} className={activeTool === tool ? "active" : ""} onClick={() => chooseTool(tool)}><Icon size={12}/>{DRAWING_LABELS[tool]}</button>; })}</div></details>)}
        <span className="drawing-style-controls"><label title="Drawing color"><Palette size={12}/><input aria-label="Drawing color" type="color" value={selectedDrawing?.color ?? drawingColor} onChange={event => { setDrawingColor(event.target.value); if (selectedDrawing) updateSelected({ color: event.target.value }); }}/></label><select aria-label="Drawing thickness" title="Line thickness" value={selectedDrawing?.width ?? drawingWidth} onChange={event => { const value = Number(event.target.value) as 1 | 2 | 3 | 4; setDrawingWidth(value); if (selectedDrawing) updateSelected({ width: value }); }}>{[1,2,3,4].map(value => <option key={value} value={value}>{value}px</option>)}</select><select aria-label="Drawing line style" title="Line style" value={selectedDrawing?.lineStyle ?? drawingLineStyle} onChange={event => { const value = event.target.value as DrawingLineStyle; setDrawingLineStyle(value); if (selectedDrawing) updateSelected({ lineStyle: value }); }}><option value="solid">Solid</option><option value="dashed">Dashed</option><option value="dotted">Dotted</option></select></span>
        <button type="button" title="Undo drawing" onClick={undoDrawing}><Undo2 size={12}/></button><button type="button" title="Redo drawing" onClick={redoDrawing}><Redo2 size={12}/></button>
        <button type="button" title={drawingsHidden ? "Show drawings" : "Hide drawings"} aria-pressed={drawingsHidden} onClick={() => setDrawingsHidden(value => !value)}>{drawingsHidden ? <Eye size={12}/> : <EyeOff size={12}/>}</button>
        <button type="button" title={selectedDrawing?.locked ? "Unlock selected drawing" : "Lock selected drawing"} disabled={!selectedDrawing} onClick={() => selectedDrawing && updateSelected({ locked: !selectedDrawing.locked })}>{selectedDrawing?.locked ? <Unlock size={12}/> : <Lock size={12}/>}</button>
        <button type="button" title="Delete selected drawing" disabled={!selectedDrawing} onClick={() => { if (selectedDrawingId) replaceDrawings(drawingsRef.current.filter(item => item.id !== selectedDrawingId)); setSelectedDrawingId(null); }}><Trash2 size={12}/></button>
        <button type="button" title="Clear all drawings" disabled={!drawings.length} onClick={() => { replaceDrawings([]); setSelectedDrawingId(null); }}>Clear</button>
        <button type="button" onClick={() => setShowEma(value => !value)} className={showEma ? "active" : ""} aria-pressed={showEma}>EMA 9</button>
        <button type="button" onClick={() => void toggleFullscreen()} aria-label={fullscreen ? "Exit fullscreen chart" : "Fullscreen chart"} title="Fullscreen chart"><Expand size={12}/></button>
        <span className="candle-chart-source">Deriv OHLC · {candles.length ? candles.length + " bars" : "history loading"}</span>
        <span className="drawing-save-state" role="status">{drawingSaveStatus} · {drawings.length}</span>
      </div>
    </div>
    <div ref={hostRef} className="candlestick-chart" aria-label={`${symbol} ${timeframeLabels[timeframe]} candlestick chart`} />
    {(loading || error || chartError) && <div className={`candle-chart-message ${error || chartError ? "error" : ""}`}>{error || chartError || `Loading ${timeframeLabels[timeframe]} OHLC history from Deriv…`}</div>}
    {!loading && !error && !chartError && candles.length === 0 && <div className="candle-chart-message">No historical candles were returned for this market and timeframe.</div>}
    <div className="candle-chart-credit">Charting by <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">TradingView Lightweight Charts™</a>. Prices and candles are supplied by Deriv.</div>
  </div>;
}
