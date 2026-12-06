import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { DRAWING_TOOLS } from "@/lib/chart/drawings";

export const dynamic = "force-dynamic";
const symbolSchema = z.string().regex(/^[A-Za-z0-9_]{2,30}$/);
const drawingSchema = z.object({
  id: z.string().uuid(),
  tool: z.enum(DRAWING_TOOLS),
  anchors: z.array(z.object({ epoch: z.number().int().positive(), price: z.number().finite().positive() })).min(1).max(3),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  width: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  lineStyle: z.enum(["solid", "dashed", "dotted"]),
  locked: z.boolean(),
});
const collectionSchema = z.array(drawingSchema).max(200);

async function authenticatedClient(request: Request) {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  const userId = data?.claims?.sub;
  if (error || !userId) return { response: NextResponse.json({ error: "Sign in required." }, { status: 401 }) };
  const symbol = new URL(request.url).searchParams.get("symbol") ?? "";
  if (!symbolSchema.safeParse(symbol).success) return { response: NextResponse.json({ error: "Invalid market symbol." }, { status: 400 }) };
  return { supabase, userId, symbol };
}

export async function GET(request: Request) {
  const auth = await authenticatedClient(request);
  if ("response" in auth) return auth.response;
  const { data, error } = await auth.supabase.from("chart_drawings").select("drawings,updated_at").eq("user_id", auth.userId).eq("market_symbol", auth.symbol).maybeSingle();
  if (error) return NextResponse.json({ error: "Saved chart drawings are unavailable. Apply the chart drawings migration." }, { status: 503 });
  return NextResponse.json({ drawings: data?.drawings ?? [], updatedAt: data?.updated_at ?? null }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function PUT(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  const auth = await authenticatedClient(request);
  if ("response" in auth) return auth.response;
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > 250_000) return NextResponse.json({ error: "Drawing set is too large." }, { status: 413 });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid drawing data." }, { status: 400 }); }
  const parsed = collectionSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Drawing data did not pass validation." }, { status: 400 });
  const { data, error } = await auth.supabase.from("chart_drawings").upsert({ user_id: auth.userId, market_symbol: auth.symbol, drawings: parsed.data, updated_at: new Date().toISOString() }, { onConflict: "user_id,market_symbol" }).select("updated_at").single();
  if (error) return NextResponse.json({ error: "Drawings could not be saved." }, { status: 503 });
  return NextResponse.json({ saved: true, updatedAt: data.updated_at }, { headers: { "Cache-Control": "private, no-store" } });
}
