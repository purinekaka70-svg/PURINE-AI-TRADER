import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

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
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 }); }
  const parsed = snapshotSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Invalid market snapshot batch." }, { status: 400 });
  const now = Math.floor(Date.now() / 1000);
  if (parsed.data.ticks.some(tick => tick.epoch > now + 60 || tick.epoch < now - 7 * 86400)) return NextResponse.json({ error: "Snapshot time is outside the accepted range." }, { status: 400 });
  if (parsed.data.ticks.some((tick, index, ticks) => index > 0 && tick.epoch < ticks[index - 1].epoch)) return NextResponse.json({ error: "Snapshot timestamps must be ordered oldest to newest." }, { status: 400 });
  const { error } = await supabase.from("market_snapshots").upsert(parsed.data.ticks.map(tick => ({ user_id: claims.sub, market_symbol: parsed.data.symbol, observed_at: new Date(tick.epoch * 1000).toISOString(), price: tick.quote, source: "deriv_public_client" })), { onConflict: "user_id,market_symbol,observed_at,price", ignoreDuplicates: true });
  if (error) return NextResponse.json({ error: "Market history could not be saved." }, { status: 503 });
  const { data: openSignals } = await supabase.from("ai_signals").select("id,direction,evaluated_at,entry_price,outcome_target_ticks").eq("user_id", claims.sub).eq("market_symbol", parsed.data.symbol).is("outcome", null).order("evaluated_at", { ascending: true }).limit(50);
  if (openSignals?.length) {
    const earliest = openSignals[0].evaluated_at;
    const { data: laterTicks } = await supabase.from("market_snapshots").select("observed_at,price,observation_seq").eq("user_id", claims.sub).eq("market_symbol", parsed.data.symbol).gt("observed_at", earliest).order("observed_at", { ascending: true }).order("observation_seq", { ascending: true }).limit(1000);
    if (laterTicks) {
      for (const signal of openSignals) {
        if (signal.entry_price === null) continue;
        const horizon = Number(signal.outcome_target_ticks);
        const forward = laterTicks.filter(tick => tick.observed_at > signal.evaluated_at).slice(0, horizon);
        if (forward.length < horizon) continue;
        const exitPrice = Number(forward[horizon - 1].price);
        const entryPrice = Number(signal.entry_price);
        const outcome = signal.direction === "WAIT" || exitPrice === entryPrice ? "neutral" : (signal.direction === "RISE" ? exitPrice > entryPrice : exitPrice < entryPrice) ? "win" : "loss";
        await supabase.from("ai_signals").update({ outcome, outcome_recorded_at: new Date().toISOString() }).eq("id", signal.id).eq("user_id", claims.sub).is("outcome", null);
      }
    }
  }
  return NextResponse.json({ saved: parsed.data.ticks.length }, { headers: { "Cache-Control": "private, no-store" } });
}
