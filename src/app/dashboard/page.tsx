import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { DashboardTerminal } from "@/components/dashboard/terminal";
import { signOut } from "@/app/auth/actions";

export const dynamic = "force-dynamic";
export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ deriv_error?: string; deriv_connected?: string }> }) {
  const query = await searchParams;
  const supabase = await createClient();
  const { data: claimsData, error } = await supabase.auth.getClaims();
  const claims = claimsData?.claims;
  if (error || !claims?.sub) redirect("/login?message=Please+sign+in+to+continue.");
  const { data: profile } = await supabase.from("user_profiles").select("display_name,auth_provider").eq("id", claims.sub as string).maybeSingle();
  const userLabel = profile?.auth_provider === "deriv" ? profile.display_name || "Deriv trader" : typeof claims.email === "string" ? claims.email : "Account";
  return <DashboardTerminal userLabel={userLabel} signOutAction={signOut} derivError={query.deriv_error} derivConnected={query.deriv_connected === "1"}/>;
}
