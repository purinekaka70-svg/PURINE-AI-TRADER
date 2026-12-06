import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchDerivMarketData } from "@/lib/deriv/public-market";
import { readSafeJson } from "@/lib/http/safe-json";

export const dynamic = "force-dynamic";
const bodySchema = z.object({
  symbol: z.string().regex(/^\w{2,30}$/),
  timeframe: z.number().int().refine(value => [60, 300, 900, 1800, 3600].includes(value)),
  candles: z.array(z.object({ epoch: z.number().int().positive(), open: z.number().finite().positive(), high: z.number().finite().positive(), low: z.number().finite().positive(), close: z.number().finite().positive() })).min(1).max(500),
});

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  const supabase = await createClient();
  const { data: claims, error: authError } = await supabase.auth.getClaims();
  const userId = claims?.claims?.sub;
  if (authError || !userId) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const body = await readSafeJson(request, 192 * 1024);
  if (!body.ok) return NextResponse.json({ error: body.reason === "too_large" ? "Candle request is too large." : "Invalid JSON body." }, { status: body.reason === "too_large" ? 413 : 400 });
  const parsed = bodySchema.safeParse(body.value);
  if (!parsed.success) return NextResponse.json({ error: "Invalid candle request." }, { status: 400 });
  let admin;
  try { admin = createAdminClient(); } catch { return NextResponse.json({ error: "Trusted server-side Supabase credentials are required to store verified candles." }, { status: 503 }); }
  let trusted;
  const requested = parsed.data.candles;
  const start = requested[0].epoch, end = requested.at(-1)!.epoch, now = Math.floor(Date.now() / 1000);
  if (requested.some((c, i) => i > 0 && c.epoch <= requested[i - 1].epoch) || start < now - 7 * 86400 || end > now + 5 || end - start > 500 * parsed.data.timeframe) return NextResponse.json({ error: "Candle range must be ordered, recent, and bounded." }, { status: 400 });
  try { trusted = await fetchDerivMarketData(parsed.data.symbol, parsed.data.timeframe, 1, 500, { start, end }); }
  catch { return NextResponse.json({ error: "Deriv candles could not be verified; client-submitted candles were not saved." }, { status: 502 }); }
  const verifiedCandles = trusted.candles.filter(c => c.epoch >= start && c.epoch <= end);
  if (!verifiedCandles.length) return NextResponse.json({ error: "Deriv returned no candles for the requested range." }, { status: 502 });
  const rows = verifiedCandles.map(c => ({ user_id: userId, market_symbol: parsed.data.symbol, timeframe_seconds: parsed.data.timeframe, candle_epoch: c.epoch, open: c.open, high: c.high, low: c.low, close: c.close, data_verified: true }));
  const { error } = await admin.from("market_candles").upsert(rows, { onConflict: "user_id,market_symbol,timeframe_seconds,candle_epoch" });
  if (error) return NextResponse.json({ error: "Verified historical candles could not be saved. Apply the market candle migration." }, { status: 503 });
  return NextResponse.json({ saved: rows.length, source: "deriv_server_verified" }, { headers: { "Cache-Control": "private, no-store" } });
}
