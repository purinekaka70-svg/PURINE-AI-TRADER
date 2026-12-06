import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchDerivMarketData } from "@/lib/deriv/public-market";
import { readSafeJson } from "@/lib/http/safe-json";

export const dynamic = "force-dynamic";
const snapshotSchema = z.object({
  symbol: z.string().regex(/^\w{2,30}$/),
  ticks: z.array(z.object({ quote: z.number().finite().positive(), epoch: z.number().int().positive() })).min(1).max(50),
});

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  const supabase = await createClient();
  const { data: claimsData, error: authError } = await supabase.auth.getClaims();
  const claims = claimsData?.claims;
  if (authError || !claims?.sub) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  let admin;
  try { admin = createAdminClient(); } catch { return NextResponse.json({ error: "Trusted server-side Supabase credentials are required to store verified market data." }, { status: 503 }); }
  const body = await readSafeJson(request, 32 * 1024);
  if (!body.ok) return NextResponse.json({ error: body.reason === "too_large" ? "Market snapshot request is too large." : "Invalid JSON body." }, { status: body.reason === "too_large" ? 413 : 400 });
  const parsed = snapshotSchema.safeParse(body.value);
  if (!parsed.success) return NextResponse.json({ error: "Invalid market snapshot batch." }, { status: 400 });
  const now = Math.floor(Date.now() / 1000);
  if (parsed.data.ticks.some(tick => tick.epoch > now + 60 || tick.epoch < now - 7 * 86400)) return NextResponse.json({ error: "Snapshot time is outside the accepted range." }, { status: 400 });
  if (parsed.data.ticks.some((tick, index, ticks) => index > 0 && tick.epoch < ticks[index - 1].epoch)) return NextResponse.json({ error: "Snapshot timestamps must be ordered oldest to newest." }, { status: 400 });
  let trustedTicks: Awaited<ReturnType<typeof fetchDerivMarketData>>["ticks"];
  try { ({ ticks: trustedTicks } = await fetchDerivMarketData(parsed.data.symbol, 60, 50, 1)); }
  catch { return NextResponse.json({ error: "Deriv market data could not be verified; no client-submitted prices were saved." }, { status: 502 }); }
  const freshTicks = trustedTicks.filter(tick => tick.epoch >= now - 120 && tick.epoch <= now + 5);
  if (!freshTicks.length) return NextResponse.json({ error: "Deriv returned no current observations to save." }, { status: 502 });
  const { error } = await admin.from("market_snapshots").upsert(freshTicks.map(tick => ({ user_id: claims.sub, market_symbol: parsed.data.symbol, observed_at: new Date(tick.epoch * 1000).toISOString(), price: tick.quote, source: "deriv_server_verified" })), { onConflict: "user_id,market_symbol,observed_at,price", ignoreDuplicates: true });
  if (error) return NextResponse.json({ error: "Market history could not be saved." }, { status: 503 });
  const { data: openSignals } = await admin.from("ai_signals").select("id,direction,evaluated_at,entry_observation_seq,entry_price,outcome_target_ticks,outcome_horizon_seconds").eq("user_id", claims.sub).eq("market_symbol", parsed.data.symbol).is("outcome", null).order("evaluated_at", { ascending: true }).limit(50);
  if (openSignals?.length) {
    const earliestSeq = Math.min(...openSignals.map(s => Number(s.entry_observation_seq ?? 0)));
    const { data: laterTicks } = await admin.from("market_snapshots").select("observed_at,price,observation_seq,source").eq("user_id", claims.sub).eq("market_symbol", parsed.data.symbol).eq("source", "deriv_server_verified").gt("observation_seq", earliestSeq).order("observation_seq", { ascending: true }).limit(1000);
    if (laterTicks) {
      for (const signal of openSignals) {
        if (signal.entry_price === null) continue;
        const horizonSeconds = Number(signal.outcome_horizon_seconds ?? 0);
        if (horizonSeconds > 0) {
          const targetTime = new Date(new Date(signal.evaluated_at).getTime() + horizonSeconds * 1000).toISOString();
          const exitTick = laterTicks.find(tick => tick.observed_at >= targetTime);
          if (!exitTick) continue;
          const exitPrice = Number(exitTick.price);
          const entryPrice = Number(signal.entry_price);
          const outcome = signal.direction === "WAIT" || exitPrice === entryPrice ? "neutral" : (signal.direction === "RISE" ? exitPrice > entryPrice : exitPrice < entryPrice) ? "win" : "loss";
          await admin.from("ai_signals").update({ outcome, outcome_recorded_at: exitTick.observed_at }).eq("id", signal.id).eq("user_id", claims.sub).is("outcome", null);
          continue;
        }
        const horizon = Number(signal.outcome_target_ticks);
        const forward = (signal.entry_observation_seq == null
          ? laterTicks.filter(tick => tick.observed_at > signal.evaluated_at)
          : laterTicks.filter(tick => Number(tick.observation_seq) > Number(signal.entry_observation_seq))).slice(0, horizon);
        if (forward.length < horizon) continue;
        const exitPrice = Number(forward[horizon - 1].price);
        const entryPrice = Number(signal.entry_price);
        const outcome = signal.direction === "WAIT" || exitPrice === entryPrice ? "neutral" : (signal.direction === "RISE" ? exitPrice > entryPrice : exitPrice < entryPrice) ? "win" : "loss";
        await admin.from("ai_signals").update({ outcome, outcome_recorded_at: new Date().toISOString() }).eq("id", signal.id).eq("user_id", claims.sub).is("outcome", null);
      }
    }
  }
  return NextResponse.json({ saved: freshTicks.length, source: "deriv_server_verified" }, { headers: { "Cache-Control": "private, no-store" } });
}
