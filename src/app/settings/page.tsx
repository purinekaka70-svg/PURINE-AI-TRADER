import { redirect } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { updateProfile, signOut } from "@/app/auth/actions";
import { BrandMark } from "@/components/brand/brand-mark";
import TradingSettings from "@/components/settings/trading-settings";
import { MobileBottomNav } from "@/components/navigation/mobile-bottom-nav";

export const dynamic = "force-dynamic";
export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ error?: string; message?: string }> }) {
  const query = await searchParams;
  const supabase = await createClient();
  const { data: claimsData, error } = await supabase.auth.getClaims();
  const claims = claimsData?.claims;
  if (error || !claims?.sub) redirect("/login");
  const { data: profile } = await supabase.from("user_profiles").select("display_name,auth_provider").eq("id", claims.sub).maybeSingle();
  return <main className="settings-page"><div className="settings-top"><Link href="/dashboard" className="settings-brand"><span className="brand-emblem"><BrandMark/></span><span><b>PURINE AI TRADER</b><small>THINK. ANALYSE. TRADE.</small></span></Link><form action={signOut}><button className="quiet-button">Sign out</button></form></div><nav className="settings-nav" aria-label="Main navigation"><Link href="/dashboard">Dashboard</Link><Link href="/trade">Trade</Link><Link href="/activity">Activity</Link><Link href="/settings" aria-current="page">Settings</Link></nav><section className="settings-card"><div className="auth-kicker">ACCOUNT</div><h1>Profile settings</h1><p>Manage your workspace profile. Your personal trading records remain scoped to your account.</p>{query.error && <div className="auth-alert error">{query.error}</div>}{query.message && <div className="auth-alert success">{query.message}</div>}<form action={updateProfile} className="auth-form">{profile?.auth_provider !== "deriv" && <label>Email<input value={claims.email ?? ""} readOnly/></label>}{profile?.auth_provider === "deriv" && <label>Authentication<input value="Deriv verified account" readOnly/></label>}<label>Display name<input name="display_name" defaultValue={profile?.display_name ?? ""} maxLength={80} required/></label><button className="auth-submit">Save profile</button></form><div className="settings-note">Email login uses Supabase Auth. Deriv identity is verified server-side and its access token is encrypted in an HttpOnly cookie.</div></section><TradingSettings/><MobileBottomNav/></main>;
}
