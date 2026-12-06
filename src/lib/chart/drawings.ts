export const DRAWING_TOOLS = [
  "trend_line", "horizontal_line", "vertical_line", "ray", "extended_line", "horizontal_ray", "arrow",
  "rectangle", "circle", "ellipse", "triangle", "trend_channel", "parallel_channel", "horizontal_zone",
  "support_level", "resistance_level", "entry_zone", "stop_level", "target_level", "long_position", "short_position",
  "price_range", "date_range", "price_time_range", "ruler",
] as const;

export type DrawingTool = typeof DRAWING_TOOLS[number];
export type DrawingAnchor = { epoch: number; price: number };
export type DrawingLineStyle = "solid" | "dashed" | "dotted";
export type ChartDrawing = {
  id: string;
  tool: DrawingTool;
  anchors: DrawingAnchor[];
  color: string;
  width: 1 | 2 | 3 | 4;
  lineStyle: DrawingLineStyle;
  locked: boolean;
};

const marketAnnotationTools = new Set<DrawingTool>(["support_level", "resistance_level", "entry_zone", "stop_level", "target_level", "long_position", "short_position"]);
export function readUserMarketAnnotations(raw: unknown): Pick<ChartDrawing, "id" | "tool" | "anchors">[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap(item => {
    if (!item || typeof item !== "object") return [];
    const drawing = item as Partial<ChartDrawing>;
    if (typeof drawing.id !== "string" || !DRAWING_TOOLS.includes(drawing.tool as DrawingTool) || !drawing.tool || !marketAnnotationTools.has(drawing.tool) || !Array.isArray(drawing.anchors)) return [];
    const anchors = drawing.anchors.filter(anchor => anchor && Number.isInteger(anchor.epoch) && anchor.epoch > 0 && Number.isFinite(anchor.price) && anchor.price > 0);
    return anchors.length ? [{ id: drawing.id, tool: drawing.tool, anchors }] : [];
  }).slice(0, 100);
}

export const DRAWING_GROUPS: { label: string; tools: DrawingTool[] }[] = [
  { label: "Lines", tools: ["trend_line", "horizontal_line", "vertical_line", "ray", "extended_line", "horizontal_ray", "arrow"] },
  { label: "Shapes", tools: ["rectangle", "circle", "ellipse", "triangle", "trend_channel", "parallel_channel", "horizontal_zone"] },
  { label: "Annotations", tools: ["support_level", "resistance_level", "entry_zone", "stop_level", "target_level", "long_position", "short_position"] },
  { label: "Measurements", tools: ["price_range", "date_range", "price_time_range", "ruler"] },
];

export const DRAWING_LABELS: Record<DrawingTool, string> = {
  trend_line: "Trend Line", horizontal_line: "Horizontal Line", vertical_line: "Vertical Line", ray: "Ray", extended_line: "Extended Line", horizontal_ray: "Horizontal Ray", arrow: "Arrow",
  rectangle: "Rectangle", circle: "Circle", ellipse: "Ellipse", triangle: "Triangle", trend_channel: "Trend Channel", parallel_channel: "Parallel Channel", horizontal_zone: "Horizontal Zone",
  support_level: "Support Level", resistance_level: "Resistance Level", entry_zone: "Entry Zone", stop_level: "Stop Level", target_level: "Target Level", long_position: "Long Position", short_position: "Short Position",
  price_range: "Price Range", date_range: "Date Range", price_time_range: "Price and Time Range", ruler: "Ruler",
};

export function drawingPointCount(tool: DrawingTool) {
  if (["horizontal_line", "vertical_line", "horizontal_ray", "support_level", "resistance_level", "stop_level", "target_level"].includes(tool)) return 1;
  if (["triangle", "trend_channel", "parallel_channel", "long_position", "short_position"].includes(tool)) return 3;
  return 2;
}
