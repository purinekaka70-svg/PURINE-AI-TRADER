import type { CanvasRenderingTarget2D } from "fancy-canvas";
import type { IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, PrimitiveHoveredItem, Time, UTCTimestamp } from "lightweight-charts";
import type { ChartDrawing, DrawingAnchor } from "@/lib/chart/drawings";

type Point = { x: number; y: number };
const horizontalTools = new Set(["horizontal_line", "support_level", "resistance_level", "stop_level", "target_level"]);

function hexAlpha(color: string, alpha: number) {
  const match = /^#([\da-f]{6})$/i.exec(color);
  if (!match) return `rgba(214,181,104,${alpha})`;
  const value = Number.parseInt(match[1], 16);
  return `rgba(${value >> 16},${(value >> 8) & 255},${value & 255},${alpha})`;
}

function pointDistance(p: Point, a: Point, b: Point) {
  const dx = b.x - a.x, dy = b.y - a.y, length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

class DrawingRenderer implements IPrimitivePaneRenderer {
  private readonly owner: ChartDrawingPrimitive;
  constructor(owner: ChartDrawingPrimitive) { this.owner = owner; }
  draw(target: CanvasRenderingTarget2D) {
    target.useMediaCoordinateSpace(({ context, mediaSize }) => this.owner.draw(context, mediaSize.width, mediaSize.height));
  }
}

class DrawingView implements IPrimitivePaneView {
  private readonly rendererInstance: DrawingRenderer;
  constructor(rendererInstance: DrawingRenderer) { this.rendererInstance = rendererInstance; }
  zOrder() { return "top" as const; }
  renderer() { return this.rendererInstance; }
}

/** Draws chart-anchored objects inside Lightweight Charts' own pane canvas. */
export class ChartDrawingPrimitive implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private series: ISeriesApi<"Candlestick"> | null = null;
  private requestUpdate: (() => void) | null = null;
  private drawings: ChartDrawing[] = [];
  private automaticDrawings: ChartDrawing[] = [];
  private preview: ChartDrawing | null = null;
  private selectedId: string | null = null;
  private drawingsVisible = true;
  private readonly rendererInstance = new DrawingRenderer(this);
  private readonly view = new DrawingView(this.rendererInstance);

  attached(parameter: Parameters<NonNullable<ISeriesPrimitive<Time>["attached"]>>[0]) {
    this.chart = parameter.chart;
    this.series = parameter.series as ISeriesApi<"Candlestick">;
    this.requestUpdate = parameter.requestUpdate;
  }
  detached() { this.chart = null; this.series = null; this.requestUpdate = null; }
  updateAllViews() {}
  paneViews(): readonly IPrimitivePaneView[] { return [this.view]; }
  setDrawings(drawings: ChartDrawing[]) { this.drawings = drawings; this.requestUpdate?.(); }
  setAutomaticDrawings(drawings: ChartDrawing[]) { this.automaticDrawings = drawings; this.requestUpdate?.(); }
  setPreview(preview: ChartDrawing | null) { this.preview = preview; this.requestUpdate?.(); }
  setSelected(id: string | null) { this.selectedId = id; this.requestUpdate?.(); }
  setVisible(visible: boolean) { this.drawingsVisible = visible; this.requestUpdate?.(); }

  private coords(anchor: DrawingAnchor, horizontalOnly = false): Point | null {
    if (!this.chart || !this.series) return null;
    const x = this.chart.timeScale().timeToCoordinate(anchor.epoch as UTCTimestamp);
    const y = this.series.priceToCoordinate(anchor.price);
    if (y === null) return null;
    // Horizontal price levels span the pane and do not depend on their anchor
    // time being inside the chart's currently loaded/visible time range.
    if (horizontalOnly) return { x: x ?? 0, y };
    return x === null ? null : { x, y };
  }

  findDrawingAt(point: Point) {
    if (!this.drawingsVisible) return null;
    const all = [...this.drawings, ...(this.preview ? [this.preview] : [])];
    for (const drawing of all.reverse()) {
      if (drawing.anchors.length < 1) continue;
      const points = drawing.anchors.map(anchor => this.coords(anchor, horizontalTools.has(drawing.tool)));
      if (points.some(value => value === null)) continue;
      const visiblePoints = points as Point[];
      if (visiblePoints.length === 1) {
        const horizontal = ["horizontal_line", "horizontal_ray", "support_level", "resistance_level", "stop_level", "target_level"].includes(drawing.tool);
        const distance = horizontal ? Math.abs(point.y - visiblePoints[0].y) : Math.abs(point.x - visiblePoints[0].x);
        if (distance <= 9) return drawing.id;
      } else {
        const a = visiblePoints[0], b = visiblePoints[1];
        const left = Math.min(a.x, b.x) - 8, right = Math.max(a.x, b.x) + 8;
        const top = Math.min(a.y, b.y) - 8, bottom = Math.max(a.y, b.y) + 8;
        const nearLine = pointDistance(point, a, b) <= 8;
        const inBounds = point.x >= left && point.x <= right && point.y >= top && point.y <= bottom;
        if (nearLine || inBounds) return drawing.id;
      }
    }
    return null;
  }

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    const id = this.findDrawingAt({ x, y });
    return id ? { externalId: id, cursorStyle: "pointer", zOrder: "top" } : null;
  }

  draw(ctx: CanvasRenderingContext2D, width: number, height: number) {
    if (!this.drawingsVisible) return;
    const all = [...this.drawings, ...this.automaticDrawings, ...(this.preview ? [this.preview] : [])];
    const labels = all.flatMap(drawing => {
      const text = this.labelFor(drawing);
      if (!text || !drawing.anchors.length) return [];
      const point = this.coords(drawing.anchors[0], horizontalTools.has(drawing.tool));
      return point ? [{ drawing, text, anchorY: point.y, labelY: point.y }] : [];
    }).sort((a, b) => a.anchorY - b.anchorY);
    if (labels.length) {
      const top = 14, bottom = Math.max(top, height - 6);
      const gap = Math.min(15, (bottom - top) / Math.max(1, labels.length - 1));
      for (let index = 0; index < labels.length; index++) labels[index].labelY = Math.max(index ? labels[index - 1].labelY + gap : top, Math.min(bottom, labels[index].anchorY));
      if (labels.at(-1)!.labelY > bottom) {
        labels[labels.length - 1].labelY = bottom;
        for (let index = labels.length - 2; index >= 0; index--) labels[index].labelY = Math.min(labels[index].labelY, labels[index + 1].labelY - gap);
      }
      if (labels[0].labelY < top) {
        labels[0].labelY = top;
        for (let index = 1; index < labels.length; index++) labels[index].labelY = Math.max(labels[index].labelY, labels[index - 1].labelY + gap);
      }
    }
    const labelYById = new Map(labels.map(item => [item.drawing.id, item.labelY]));
    for (const drawing of all) {
      const points = drawing.anchors.map(anchor => this.coords(anchor, horizontalTools.has(drawing.tool)));
      if (points.some(value => value === null)) continue;
      const automatic = this.automaticDrawings.includes(drawing);
      const anchorY = (points as Point[])[0]?.y ?? 0;
      const labelY = labelYById.get(drawing.id);
      if (labelY !== undefined && Math.abs(labelY - anchorY) > 7) {
        ctx.save(); ctx.strokeStyle = hexAlpha(drawing.color, 0.8); ctx.lineWidth = 1; ctx.setLineDash([]);
        ctx.beginPath(); ctx.moveTo(4, anchorY); ctx.lineTo(4, labelY); ctx.stroke(); ctx.restore();
      }
      this.drawOne(ctx, drawing, points as Point[], width, height, drawing.id === this.selectedId && this.drawings.some(item => item.id === drawing.id), true, this.labelFor(drawing), labelY);
    }
  }

  private automaticLabel(id: string) {
    const level = /^scan-(MAJOR|MINOR)_(SUPPORT|RESISTANCE)-/.exec(id);
    if (level) return `${level[1]} ${level[2]}`;
    if (id.startsWith("scan-liquidity-RISE-")) return "RISE LIQUIDITY";
    if (id.startsWith("scan-liquidity-FALL-")) return "FALL LIQUIDITY";
    if (id.startsWith("scan-swing-high-")) return "SWING HIGH";
    if (id.startsWith("scan-swing-low-")) return "SWING LOW";
    if (id.startsWith("scan-uptrend-")) return "UPTREND";
    if (id.startsWith("scan-downtrend-")) return "DOWNTREND";
    if (id.startsWith("scan-channel-")) return "TREND CHANNEL";
    if (id.startsWith("scan-range-high-")) return "RANGE HIGH";
    if (id.startsWith("scan-range-low-")) return "RANGE LOW";
    if (id.startsWith("scan-breakout-")) return "BREAKOUT";
    if (id.startsWith("scan-breakdown-")) return "BREAKDOWN";
    if (id.startsWith("scan-fall-stop-")) return "FALL STOP";
    if (id.startsWith("scan-rise-stop-")) return "RISE STOP";
    if (id.startsWith("scan-fall-target-")) return "FALL TARGET";
    if (id.startsWith("scan-rise-target-")) return "RISE TARGET";
    const entry = /^scan-entry-(RISE|FALL)-(\d+)-/.exec(id);
    if (entry) return `${entry[1]} ENTRY · ${entry[2]}M`;
    const setup = /^scan-(RISE|FALL)-(zone|confirmation|invalidation|target)-/.exec(id);
    if (setup) return `${setup[1]} ${({ zone: "ENTRY ZONE", confirmation: "CONFIRM", invalidation: "STOP", target: "TARGET" } as const)[setup[2] as "zone" | "confirmation" | "invalidation" | "target"]}`;
    if (id.startsWith("scan-bullish")) return "BULLISH STRUCTURE BREAK";
    if (id.startsWith("scan-bearish")) return "BEARISH STRUCTURE BREAK";
    return undefined;
  }

  private labelFor(drawing: ChartDrawing) {
    return this.automaticLabel(drawing.id)
      ?? (drawing.tool === "horizontal_line" ? undefined : drawing.tool.replaceAll("_", " ").toUpperCase());
  }

  private drawOne(ctx: CanvasRenderingContext2D, drawing: ChartDrawing, points: Point[], width: number, height: number, selected: boolean, showLabel = true, customLabel?: string, labelY?: number) {
    if (!points.length) return;
    const [a, b, c] = points;
    const { tool, color, lineStyle } = drawing;
    ctx.save();
    ctx.strokeStyle = color; ctx.fillStyle = hexAlpha(color, 0.14); ctx.lineWidth = drawing.width;
    ctx.setLineDash(lineStyle === "dashed" ? [8, 5] : lineStyle === "dotted" ? [2, 4] : []);
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    const line = (p1: Point, p2: Point) => { ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.stroke(); };
    const rect = (p1: Point, p2: Point, fill = false) => {
      const x = Math.min(p1.x, p2.x), y = Math.min(p1.y, p2.y), w = Math.abs(p2.x - p1.x), h = Math.abs(p2.y - p1.y);
      ctx.beginPath(); ctx.rect(x, y, w, h); if (fill) ctx.fill(); ctx.stroke();
    };
    const arrow = (from: Point, to: Point) => {
      line(from, to);
      const angle = Math.atan2(to.y - from.y, to.x - from.x), size = 9 + drawing.width;
      line(to, { x: to.x - size * Math.cos(angle - Math.PI / 6), y: to.y - size * Math.sin(angle - Math.PI / 6) });
      line(to, { x: to.x - size * Math.cos(angle + Math.PI / 6), y: to.y - size * Math.sin(angle + Math.PI / 6) });
    };
    const label = (text: string, x: number, y: number) => {
      const textX = Math.max(4, Math.min(width - 150, x + 6)), textY = Math.max(13, Math.min(height - 4, labelY ?? y));
      ctx.save(); ctx.setLineDash([]); ctx.font = "600 11px sans-serif";
      const measuredWidth = ctx.measureText(text)?.width;
      const textWidth = Number.isFinite(measuredWidth) ? measuredWidth : text.length * 6;
      ctx.fillStyle = "rgba(8,13,18,0.88)"; ctx.fillRect(textX - 3, textY - 11, textWidth + 7, 15);
      ctx.fillStyle = color; ctx.fillText(text, textX, textY); ctx.restore();
    };

    if (["horizontal_line", "support_level", "resistance_level", "stop_level", "target_level"].includes(tool)) {
      line({ x: 0, y: a.y }, { x: width, y: a.y });
      if (showLabel && customLabel) label(customLabel, 8, a.y);
      else if (tool !== "horizontal_line" && showLabel) label(tool.replaceAll("_", " ").toUpperCase(), 8, a.y);
    } else if (tool === "vertical_line") line({ x: a.x, y: 0 }, { x: a.x, y: height });
    else if (tool === "horizontal_ray") line(a, { x: width, y: a.y });
    else if (points.length >= 2 && ["trend_line", "ray", "extended_line", "arrow"].includes(tool)) {
      if (tool === "arrow") arrow(a, b);
      else if (tool === "trend_line") line(a, b);
      else {
        const dx = b.x - a.x, dy = b.y - a.y;
        if (Math.abs(dx) > 0.01) {
          const yAt = (x: number) => a.y + ((x - a.x) / dx) * dy;
          const fromX = tool === "ray" ? a.x : 0;
          const startX = tool === "extended_line" ? 0 : fromX;
          line({ x: startX, y: yAt(startX) }, { x: width, y: yAt(width) });
        }
      }
    } else if (points.length >= 2 && ["rectangle", "horizontal_zone", "entry_zone", "price_range", "price_time_range", "date_range"].includes(tool)) {
      if (tool === "date_range") {
        ctx.beginPath(); ctx.rect(Math.min(a.x, b.x), 0, Math.abs(b.x - a.x), height); ctx.fill(); ctx.stroke();
      } else if (tool === "price_range") {
        rect(a, b, true);
        const delta = drawing.anchors[1].price - drawing.anchors[0].price;
        const percent = drawing.anchors[0].price ? delta / drawing.anchors[0].price * 100 : 0;
        label(`${delta >= 0 ? "+" : ""}${delta.toFixed(4)} (${percent >= 0 ? "+" : ""}${percent.toFixed(2)}%)`, b.x, b.y);
      } else rect(a, b, true);
      if (showLabel && customLabel) label(customLabel, Math.min(a.x, b.x), Math.min(a.y, b.y));
      else if (showLabel && ["entry_zone", "horizontal_zone"].includes(tool)) label(tool.replaceAll("_", " ").toUpperCase(), Math.min(a.x, b.x), Math.min(a.y, b.y));
      if (showLabel && tool === "price_time_range") label(`${Math.abs(drawing.anchors[1].epoch - drawing.anchors[0].epoch)}s · Δ ${Math.abs(drawing.anchors[1].price - drawing.anchors[0].price).toFixed(4)}`, b.x, b.y);
      if (showLabel && tool === "date_range") label(`${Math.abs(drawing.anchors[1].epoch - drawing.anchors[0].epoch)}s`, Math.min(a.x, b.x), 20);
    } else if (points.length >= 2 && ["circle", "ellipse"].includes(tool)) {
      const rx = Math.max(1, Math.abs(b.x - a.x) / 2), ry = Math.max(1, Math.abs(b.y - a.y) / 2);
      ctx.beginPath(); ctx.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, tool === "circle" ? Math.max(rx, ry) : rx, tool === "circle" ? Math.max(rx, ry) : ry, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    } else if (points.length >= 2 && tool === "ruler") {
      line(a, b); if (showLabel) label(`Δ ${Math.abs(drawing.anchors[1].price - drawing.anchors[0].price).toFixed(4)} · ${Math.abs(drawing.anchors[1].epoch - drawing.anchors[0].epoch)}s`, b.x, b.y);
    } else if (points.length >= 3 && tool === "triangle") {
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.closePath(); ctx.fill(); ctx.stroke();
    } else if (points.length >= 3 && ["trend_channel", "parallel_channel"].includes(tool)) {
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
      const ox = c.x - a.x, oy = c.y - a.y, projection = (ox * dx + oy * dy) / (len * len);
      const offset = { x: c.x - (a.x + projection * dx), y: c.y - (a.y + projection * dy) };
      line(a, b); line({ x: a.x + offset.x, y: a.y + offset.y }, { x: b.x + offset.x, y: b.y + offset.y });
      line(a, { x: a.x + offset.x, y: a.y + offset.y }); line(b, { x: b.x + offset.x, y: b.y + offset.y });
    } else if (points.length >= 3 && ["long_position", "short_position"].includes(tool)) {
      const entry = a.y, stop = b.y, target = c.y, left = Math.min(a.x, b.x, c.x), right = Math.max(a.x, b.x, c.x);
      const profitColor = tool === "long_position" ? "#28bd83" : "#e35b5b", lossColor = tool === "long_position" ? "#e35b5b" : "#28bd83";
      ctx.fillStyle = hexAlpha(profitColor, 0.17); ctx.fillRect(left, Math.min(entry, target), Math.max(12, right - left), Math.abs(target - entry));
      ctx.fillStyle = hexAlpha(lossColor, 0.17); ctx.fillRect(left, Math.min(entry, stop), Math.max(12, right - left), Math.abs(stop - entry));
      ctx.strokeStyle = color; line({ x: left, y: entry }, { x: right, y: entry }); line({ x: left, y: stop }, { x: right, y: stop }); line({ x: left, y: target }, { x: right, y: target });
      if (showLabel) label(tool === "long_position" ? "LONG POSITION" : "SHORT POSITION", left, Math.min(entry, stop, target));
    }

    if (selected) for (const point of points) {
      ctx.setLineDash([]); ctx.beginPath(); ctx.arc(point.x, point.y, 4, 0, Math.PI * 2); ctx.fillStyle = "#fff"; ctx.fill(); ctx.strokeStyle = color; ctx.stroke();
    }
    ctx.restore();
  }
}
