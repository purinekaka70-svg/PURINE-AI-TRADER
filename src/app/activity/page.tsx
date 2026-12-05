import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { signOut } from "@/app/auth/actions";
import { DashboardTerminal } from "@/components/dashboard/terminal";

export const dynamic = "force-dynamic";
export default async function ActivityPage() {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (error || !claims?.sub) redirect("/login?message=Please+sign+in+to+continue.");
  const { data: profile } = await supabase.from("user_profiles").select("display_name,auth_provider").eq("id", claims.sub as string).maybeSingle();
  const userLabel = profile?.auth_provider === "deriv" ? profile.display_name || "Deriv trader" : typeof claims.email === "string" ? claims.email : "Account";
  return <DashboardTerminal userLabel={userLabel} signOutAction={signOut} pageMode="activity"/>;
}
