import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { runWalkForwardBacktest } from "@/lib/analysis/backtest";
import { readSafeJson } from "@/lib/http/safe-json";

export const dynamic = "force-dynamic";
const requestSchema = z.object({ symbol: z.string().regex(/^\w{2,30}$/) });

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  const supabase = await createClient();
  const { data: claimsData, error: authError } = await supabase.auth.getClaims();
  const subject = claimsData?.claims?.sub;
  if (authError || !subject) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const body = await readSafeJson(request, 4 * 1024);
  if (!body.ok) return NextResponse.json({ error: body.reason === "too_large" ? "Backtest request is too large." : "Invalid JSON body." }, { status: body.reason === "too_large" ? 413 : 400 });
  const parsed = requestSchema.safeParse(body.value);
  if (!parsed.success) return NextResponse.json({ error: "Invalid market symbol." }, { status: 400 });
  const ticks: { price: number; observed_at: string; observation_seq: number }[] = [];
  for (let offset = 0; offset < 6000; offset += 1000) {
    const { data, error } = await supabase.from("market_snapshots").select("price,observed_at,observation_seq").eq("user_id", subject).eq("market_symbol", parsed.data.symbol).eq("source", "deriv_server_verified").order("observed_at", { ascending: true }).order("observation_seq", { ascending: true }).range(offset, offset + 999);
    if (error) return NextResponse.json({ error: "Historical market data is unavailable. Apply the latest Supabase migrations." }, { status: 503 });
    ticks.push(...(data ?? []));
    if ((data?.length ?? 0) < 1000) break;
  }
  let report;
  try { report = runWalkForwardBacktest(ticks.map(t => ({ quote: Number(t.price), epoch: Math.floor(new Date(t.observed_at).getTime() / 1000) }))); }
  catch (cause) { return NextResponse.json({ error: cause instanceof Error ? cause.message : "Not enough stored observations for this backtest." }, { status: 422 }); }
  const { data: saved, error: saveError } = await supabase.from("backtest_runs").insert({ user_id: subject, market_symbol: parsed.data.symbol, strategy_version: report.strategyVersion, report }).select("id,created_at").single();
  if (saveError) return NextResponse.json({ error: "Backtest completed but could not be saved. Apply the latest Supabase migrations." }, { status: 503 });
  return NextResponse.json({ id: saved.id, createdAt: saved.created_at, report }, { headers: { "Cache-Control": "private, no-store" } });
}
