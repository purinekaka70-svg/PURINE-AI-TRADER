import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { analyzeAcrossTimeframes, readUserMarketAnnotations } from "@/lib/analysis/central-engine";
import { createCentralDecision } from "@/lib/analysis/decision";
import { verifyVisualMarket } from "@/lib/analysis/visual-verification";
import { fetchDerivMultiTimeframeData } from "@/lib/deriv/public-market";
import { readSafeJson } from "@/lib/http/safe-json";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const requestSchema = z.object({
  image: z.string().regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/).max(1_400_000),
  expectedSymbol: z.string().regex(/^\w{2,30}$/),
  expectedMarketName: z.string().trim().min(1).max(100),
  expectedTimeframe: z.number().int().refine(value => [60, 300, 900, 1800, 3600].includes(value)),
  expectedStake: z.number().finite().positive().max(100_000),
  expectedCurrency: z.string().trim().min(1).max(16),
  expectedDurationMinutes: z.number().int().refine(value => [1, 2, 5, 10, 15].includes(value)),
  expectedAccountMode: z.literal("DEMO"),
});

const visualSchema = z.object({
  platform: z.string().max(80).nullable(),
  chartVisible: z.boolean(),
  marketSymbol: z.string().max(30).nullable(),
  timeframeSeconds: z.number().int().positive().nullable(),
  visiblePrice: z.number().finite().positive().nullable(),
  visibleStake: z.number().finite().positive().nullable(),
  visibleCurrency: z.string().max(16).nullable(),
  accountMode: z.enum(["DEMO", "LIVE", "UNKNOWN"]),
  chartTrend: z.enum(["UP", "DOWN", "SIDEWAYS", "UNCLEAR"]),
  candlePattern: z.string().max(120).nullable(),
  support: z.number().finite().positive().nullable(),
  resistance: z.number().finite().positive().nullable(),
  breakout: z.string().max(120).nullable(),
  reversal: z.string().max(120).nullable(),
  indicators: z.array(z.string().max(100)).max(8),
  visibleOpenContract: z.string().max(120).nullable(),
  confidence: z.number().min(0).max(1),
  uncertainty: z.string().max(240),
});

type ResponsesPayload = { output_text?: unknown };

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > 1_500_000) return NextResponse.json({ error: "Screen frame exceeds the 1 MB limit." }, { status: 413 });
  const supabase = await createClient();
  const { data: claims, error: authError } = await supabase.auth.getClaims();
  const userId = claims?.claims?.sub;
  if (authError || !userId) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (!process.env.OPENAI_API_KEY) return NextResponse.json({ error: "Screen analysis is not configured. Add the server-only OPENAI_API_KEY." }, { status: 503 });

  const body = await readSafeJson(request, 1_500_000);
  if (!body.ok) return NextResponse.json({ error: body.reason === "too_large" ? "Screen frame exceeds the 1 MB limit." : "Invalid frame request." }, { status: body.reason === "too_large" ? 413 : 400 });
  const parsed = requestSchema.safeParse(body.value);
  if (!parsed.success) return NextResponse.json({ error: "Invalid screen frame or market context." }, { status: 400 });
  const { image, expectedSymbol, expectedMarketName, expectedTimeframe, expectedStake, expectedCurrency, expectedDurationMinutes, expectedAccountMode } = parsed.data;
  const imageBytes = Buffer.byteLength(image, "utf8");
  if (imageBytes > 1_000_000) return NextResponse.json({ error: "Screen frame exceeds the 1 MB limit." }, { status: 413 });

  let visionResponse: Response;
  try {
    visionResponse = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "content-type": "application/json" },
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]),
      body: JSON.stringify({
        model: process.env.OPENAI_VISION_MODEL || "gpt-4.1-mini",
        store: false,
        max_output_tokens: 700,
        input: [{ role: "user", content: [
          { type: "input_text", text: "Inspect this user-authorized Deriv trading-screen frame for visual market context only. Do not read, transcribe, return, or infer passwords, API keys, tokens, account IDs, email addresses, names, or other credentials. If the screen is not clearly a trading chart, return chartVisible=false and low confidence. Only report market symbol, timeframe, current market price, selected stake and currency, account mode, indicators, contract state, and chart patterns when legible. Do not make a trading recommendation. Return only JSON with keys platform, chartVisible, marketSymbol, timeframeSeconds (seconds or null), visiblePrice (number or null), visibleStake (number or null), visibleCurrency (string or null), accountMode (DEMO/LIVE/UNKNOWN), chartTrend (UP/DOWN/SIDEWAYS/UNCLEAR), candlePattern, support, resistance, breakout, reversal, indicators (string array), visibleOpenContract, confidence (0..1), uncertainty." },
          { type: "input_image", image_url: image, detail: "high" },
        ] }],
        text: { format: { type: "json_object" } },
      }),
    });
  } catch {
    return NextResponse.json({ error: "Visual analysis did not complete. No screenshot was retained and the decision remains WAIT." }, { status: 502 });
  }
  if (!visionResponse.ok) return NextResponse.json({ error: "The visual analysis provider is unavailable. No decision was made." }, { status: 502 });
  const payload = await visionResponse.json() as ResponsesPayload;
  if (typeof payload.output_text !== "string") return NextResponse.json({ error: "Visual analysis returned no readable observation." }, { status: 502 });
  let visual: z.infer<typeof visualSchema>;
  try { visual = visualSchema.parse(JSON.parse(payload.output_text)); }
  catch { return NextResponse.json({ error: "Visual analysis was incomplete or uncertain. Decision remains WAIT." }, { status: 422 }); }

  let marketData: Awaited<ReturnType<typeof fetchDerivMultiTimeframeData>> | null = null;
  let central = analyzeAcrossTimeframes({ ticks: [], candlesByTimeframe: {}, primaryTimeframe: expectedTimeframe, contractDurationMinutes: expectedDurationMinutes });
  let analysis = central.analysis;
  let apiFresh = false;
  try {
    marketData = await fetchDerivMultiTimeframeData(expectedSymbol, [60, 300, 900, 3600, expectedTimeframe]);
    const candles = marketData.candlesByTimeframe[expectedTimeframe] ?? [];
    const nowEpoch = Math.floor(Date.now() / 1000);
    const latest = marketData.ticks.at(-1);
    const latestCandle = candles.at(-1);
    apiFresh = marketData.ticks.length >= 40 && candles.length >= 30 && Boolean(latest && latestCandle)
      && nowEpoch - latest!.epoch <= 30 && latest!.epoch <= nowEpoch + 5
      && nowEpoch - latestCandle!.epoch <= expectedTimeframe * 2 + 60 && latestCandle!.epoch <= nowEpoch + 5;
    if (apiFresh && latest) {
      const historic = await Promise.all([3600, 86_400].map(age => supabase.from("market_snapshots").select("price,observed_at").eq("user_id", userId).eq("market_symbol", expectedSymbol).eq("source", "deriv_server_verified").lte("observed_at", new Date((latest.epoch - age) * 1000).toISOString()).order("observed_at", { ascending: false }).limit(1).maybeSingle()));
      const historicalTicks = historic.flatMap(row => row.data ? [{ quote: Number(row.data.price), epoch: Math.floor(new Date(row.data.observed_at).getTime() / 1000) }] : []);
      historicalTicks.push(latest);
      central = analyzeAcrossTimeframes({ ticks: marketData.ticks, candlesByTimeframe: marketData.candlesByTimeframe, primaryTimeframe: expectedTimeframe, contractDurationMinutes: expectedDurationMinutes, historicalTicks });
      analysis = central.analysis;
    }
  } catch { marketData = null; }

  const verified = verifyVisualMarket({
    visual, expectedSymbol, expectedTimeframe, expectedStake, expectedCurrency, expectedAccountMode, apiFresh,
    apiPrice: apiFresh ? marketData?.ticks.at(-1)?.quote ?? null : null,
    apiDirection: analysis.direction,
  });
  const strategyVersion = "central-engine-v3-entry-confirmation";
  const [signalPerformanceResult, learningResult, riskResult, annotationResult] = await Promise.all([
    supabase.rpc("get_signal_performance", { p_market_symbol: expectedSymbol }),
    supabase.rpc("get_strategy_learning_performance", { p_market_symbol: expectedSymbol }),
    supabase.from("deriv_demo_risk_settings").select("trading_enabled,emergency_stop,max_stake,daily_loss_limit,max_open_contracts").eq("user_id", userId).maybeSingle(),
    supabase.from("chart_drawings").select("drawings").eq("user_id", userId).eq("market_symbol", expectedSymbol).maybeSingle(),
  ]);
  const signalPerformance = Array.isArray(signalPerformanceResult.data) ? signalPerformanceResult.data[0] : null;
  const learningRows = Array.isArray(learningResult.data) ? learningResult.data : [];
  const learned = learningRows.find((item: Record<string, unknown>) => item.market_symbol === expectedSymbol && item.timeframe_seconds === expectedTimeframe && item.strategy_version === strategyVersion) as Record<string, unknown> | undefined;
  const performanceAvailable = !signalPerformanceResult.error && !learningResult.error;
  const risk = riskResult.data;
  const userAnnotations = readUserMarketAnnotations(annotationResult.data?.drawings);
  const observedAt = new Date();
  const decision = createCentralDecision({
    analysis, market: expectedSymbol, timeframeSeconds: expectedTimeframe,
    evaluatedAt: observedAt.toISOString(), expiresAt: new Date(observedAt.getTime() + 40_000).toISOString(),
    apiVerification: verified.apiVerification, visualVerification: verified.visualVerification, verificationReasons: verified.reasons,
    timeframeConfirmation: central.timeframeConfirmation,
    userAnnotations,
    performance: {
      availability: performanceAvailable ? "VERIFIED" : "UNKNOWN",
      resolvedDirectionalSignals: Number(signalPerformance?.resolved_directional_signals ?? 0),
      correctDirectionalSignals: Number(signalPerformance?.correct_directional_signals ?? 0),
      directionalHitRate: Number(signalPerformance?.resolved_directional_signals ?? 0) > 0 ? Number(signalPerformance?.correct_directional_signals ?? 0) / Number(signalPerformance?.resolved_directional_signals) : null,
      verifiedDemoContracts: learned ? Number(learned.verified_demo_contracts ?? 0) : undefined,
      realizedDemoProfitLoss: learned ? Number(learned.realized_demo_profit_loss ?? 0) : null,
      confidenceCalibrationAvailable: false,
    },
    risk: {
      level: analysis.risk,
      tradingEnabled: risk ? Boolean(risk.trading_enabled) : null,
      emergencyStop: risk ? Boolean(risk.emergency_stop) : null,
      maxStake: risk ? Number(risk.max_stake) : null,
      dailyLossLimit: risk ? Number(risk.daily_loss_limit) : null,
      maxOpenContracts: risk ? Number(risk.max_open_contracts) : null,
      sessionLimits: "ENFORCED_BY_DERIV_DEMO_RISK_ENGINE",
    },
    contract: { stake: expectedStake, currency: expectedCurrency, durationValue: expectedDurationMinutes, durationUnit: "m", accountMode: expectedAccountMode },
  });
  return NextResponse.json({
    observedAt: decision.evaluatedAt,
    status: verified.overallVerification,
    context: { symbol: expectedSymbol, timeframeSeconds: expectedTimeframe, stake: expectedStake, currency: expectedCurrency, durationMinutes: expectedDurationMinutes, accountMode: expectedAccountMode },
    visual, direction: decision.direction, decision, explanation: decision.explanation,
    mismatches: verified.reasons,
    visualVerification: verified.visualVerification,
    apiVerification: verified.apiVerification,
    overallVerification: verified.overallVerification,
    api: apiFresh && marketData ? { symbol: expectedSymbol, timeframeSeconds: expectedTimeframe, latestPrice: marketData.ticks.at(-1)?.quote ?? null, latestTickEpoch: marketData.ticks.at(-1)?.epoch ?? null, candleCount: marketData.candlesByTimeframe[expectedTimeframe]?.length ?? 0 } : null,
    analysis: { direction: analysis.direction, risk: analysis.risk, evidence: analysis.evidence, rejectionReasons: analysis.rejectionReasons },
    timeframeConfirmation: central.timeframeConfirmation,
    executionAllowed: false,
  }, { headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
}
