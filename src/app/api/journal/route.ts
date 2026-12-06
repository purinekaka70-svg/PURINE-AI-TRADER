import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { readSafeJson } from "@/lib/http/safe-json";

export const dynamic = "force-dynamic";
const entrySchema = z.object({
  marketSymbol: z.string().regex(/^\w{2,30}$/),
  direction: z.enum(["RISE", "FALL", "WAIT"]),
  notes: z.string().trim().min(1).max(1000),
  hypothetical: z.boolean(),
  result: z.enum(["win", "loss", "breakeven", "unresolved"]),
  signalId: z.string().uuid().optional().nullable(),
});

async function getSubject(supabase: Awaited<ReturnType<typeof createClient>>) {
  const { data, error } = await supabase.auth.getClaims();
  const subject = data?.claims?.sub;
  return error || !subject ? null : subject;
}

export async function GET(request: Request) {
  const supabase = await createClient();
  const subject = await getSubject(supabase);
  if (!subject) return NextResponse.json({ error: "Sign in required." }, { status: 401, headers: { "Cache-Control": "private, no-store" } });
  const symbol = new URL(request.url).searchParams.get("symbol");
  let query = supabase.from("trade_journal").select("id,signal_id,market_symbol,direction,notes,hypothetical,opened_at,closed_at,result,created_at").order("created_at", { ascending: false }).limit(50);
  if (symbol && /^\w{2,30}$/.test(symbol)) query = query.eq("market_symbol", symbol);
  const { data, error } = await query;
  if (error) return NextResponse.json({ error: "Journal is unavailable. Apply the Supabase migrations." }, { status: 503 });
  return NextResponse.json({ entries: data ?? [] }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  const supabase = await createClient();
  const subject = await getSubject(supabase);
  if (!subject) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const body = await readSafeJson(request, 8 * 1024);
  if (!body.ok) return NextResponse.json({ error: body.reason === "too_large" ? "Journal entry is too large." : "Invalid JSON body." }, { status: body.reason === "too_large" ? 413 : 400 });
  const parsed = entrySchema.safeParse(body.value);
  if (!parsed.success) return NextResponse.json({ error: "Journal entry is invalid. Check its fields and note length." }, { status: 400 });
  if (parsed.data.signalId) {
    const { data: signal } = await supabase.from("ai_signals").select("id").eq("id", parsed.data.signalId).eq("user_id", subject).maybeSingle();
    if (!signal) return NextResponse.json({ error: "The selected signal does not belong to your account." }, { status: 400 });
  }
  const closedAt = parsed.data.result === "unresolved" ? null : new Date().toISOString();
  const { data, error } = await supabase.from("trade_journal").insert({ user_id: subject, signal_id: parsed.data.signalId ?? null, market_symbol: parsed.data.marketSymbol, direction: parsed.data.direction, notes: parsed.data.notes, hypothetical: parsed.data.hypothetical, opened_at: new Date().toISOString(), closed_at: closedAt, result: parsed.data.result }).select("id,signal_id,market_symbol,direction,notes,hypothetical,opened_at,closed_at,result,created_at").single();
  if (error) return NextResponse.json({ error: "Journal entry could not be saved." }, { status: 503 });
  return NextResponse.json({ entry: data }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
}
