import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** Public liveness check. Integration diagnostics stay server-side. */
export async function GET() {
  return NextResponse.json({ status: "ok" }, { headers: { "Cache-Control": "no-store" } });
}
