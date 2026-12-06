import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { readSafeJson } from "@/lib/http/safe-json";

export const dynamic = "force-dynamic";
const settingsSchema = z.object({ selectedMarket: z.string().regex(/^\w{2,30}$/) });

export async function GET() {
  const supabase = await createClient();
  const { data: claimsData, error: authError } = await supabase.auth.getClaims();
  const subject = claimsData?.claims?.sub;
  if (authError || !subject) return NextResponse.json({ error: "Sign in required." }, { status: 401, headers: { "Cache-Control": "private, no-store" } });
  const { data, error } = await supabase.from("system_settings").select("selected_market").eq("user_id", subject).maybeSingle();
  if (error) return NextResponse.json({ error: "Settings are unavailable. Apply the Supabase migrations." }, { status: 503 });
  return NextResponse.json({ selectedMarket: data?.selected_market ?? null }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function PUT(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  const supabase = await createClient();
  const { data: claimsData, error: authError } = await supabase.auth.getClaims();
  const subject = claimsData?.claims?.sub;
  if (authError || !subject) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const body = await readSafeJson(request, 4 * 1024);
  if (!body.ok) return NextResponse.json({ error: body.reason === "too_large" ? "Settings request is too large." : "Invalid JSON body." }, { status: body.reason === "too_large" ? 413 : 400 });
  const parsed = settingsSchema.safeParse(body.value);
  if (!parsed.success) return NextResponse.json({ error: "Invalid market selection." }, { status: 400 });
  const { error } = await supabase.from("system_settings").upsert({ user_id: subject, selected_market: parsed.data.selectedMarket, demo_mode: false, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (error) return NextResponse.json({ error: "Settings could not be saved." }, { status: 503 });
  return NextResponse.json({ saved: true }, { headers: { "Cache-Control": "private, no-store" } });
}
