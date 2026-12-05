"use server";

import { z } from "zod";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { cookies } from "next/headers";
import { DERIV_TOKEN_COOKIE } from "@/lib/deriv/token-cookie";
import { createAdminClient } from "@/lib/supabase/admin";

const emailSchema = z.string().trim().email().max(254);
const passwordSchema = z.string().min(10).max(128);
const siteUrl = () => process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
const fail = (path: string, message: string): never => redirect(`${path}?error=${encodeURIComponent(message)}`);

export async function signUp(formData: FormData) {
  const email = emailSchema.safeParse(formData.get("email"));
  const password = passwordSchema.safeParse(formData.get("password"));
  if (!email.success) return fail("/signup", "Enter a valid email and a password of at least 10 characters.");
  if (!password.success) return fail("/signup", "Enter a valid email and a password of at least 10 characters.");
  const supabase = await createClient();
  const { error } = await supabase.auth.signUp({ email: email.data, password: password.data, options: { emailRedirectTo: `${siteUrl()}/auth/confirm?next=/dashboard` } });
  if (error) fail("/signup", "Account could not be created. Check your details or try again later.");
  redirect("/login?message=Check+your+email+to+verify+your+account.");
}

export async function signIn(formData: FormData) {
  const email = emailSchema.safeParse(formData.get("email"));
  const password = z.string().min(1).max(128).safeParse(formData.get("password"));
  if (!email.success) return fail("/login", "Enter your email and password.");
  if (!password.success) return fail("/login", "Enter your email and password.");
  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email: email.data, password: password.data });
  if (error) {
    if (error.code === "email_not_confirmed") fail("/login", "Verify your email using the link we sent before signing in.");
    if (error.code === "invalid_credentials") fail("/login", "Email or password is incorrect. Check both, or use Forgot password to reset it.");
    if (error.status === 429 || error.code === "over_request_rate_limit") fail("/login", "Too many sign-in attempts. Wait a few minutes, then try again.");
    if (error.name === "AuthRetryableFetchError") fail("/login", "The sign-in service could not be reached. Try again shortly.");
    fail("/login", "Sign-in is temporarily unavailable. Try again shortly.");
  }
  if (!data.user?.email_confirmed_at) {
    await supabase.auth.signOut();
    fail("/login", "Verify your email using the link we sent before signing in.");
  }
  redirect("/dashboard");
}

export async function resendConfirmation(formData: FormData) {
  const email = emailSchema.safeParse(formData.get("email"));
  if (!email.success) return fail("/login", "Enter a valid email address to request a verification link.");
  const supabase = await createClient();
  const { error } = await supabase.auth.resend({
    type: "signup",
    email: email.data,
    options: { emailRedirectTo: `${siteUrl()}/auth/confirm?next=/dashboard` },
  });
  if (error) fail("/login", "A verification email could not be sent right now. Wait a few minutes and try again.");
  redirect("/login?message=If+an+unverified+account+uses+that+email,+a+new+verification+link+has+been+sent.");
}

export async function signOut() {
  const supabase = await createClient();
  const { data: claimsData } = await supabase.auth.getClaims();
  const subject = claimsData?.claims?.sub;
  await supabase.auth.signOut();
  const cookieStore = await cookies();
  cookieStore.delete(DERIV_TOKEN_COOKIE);
  cookieStore.delete("purine_deriv_pkce");
  cookieStore.delete("purine_deriv_state");
  if (typeof subject === "string") {
    try { await createAdminClient().from("broker_connections").update({ connection_status: "disconnected", updated_at: new Date().toISOString() }).eq("user_id", subject).eq("broker", "deriv"); }
    catch { /* Local app and broker cookies are cleared even if status metadata cannot be updated. */ }
  }
  redirect("/login");
}

export async function requestPasswordReset(formData: FormData) {
  const email = emailSchema.safeParse(formData.get("email"));
  if (!email.success) return fail("/forgot-password", "Enter a valid email address.");
  const supabase = await createClient();
  const { error } = await supabase.auth.resetPasswordForEmail(email.data, { redirectTo: `${siteUrl()}/auth/confirm?next=/reset-password` });
  if (error) fail("/forgot-password", "Could not send a reset email. Try again later.");
  redirect("/forgot-password?message=If+the+account+exists,+a+reset+link+has+been+sent.");
}

export async function updatePassword(formData: FormData) {
  const password = passwordSchema.safeParse(formData.get("password"));
  if (!password.success) return fail("/reset-password", "Password must be at least 10 characters.");
  const supabase = await createClient();
  const { data: claimsData, error: claimsError } = await supabase.auth.getClaims();
  const claims = claimsData?.claims;
  if (claimsError || !claims) return fail("/login", "Your reset session expired. Request a new password reset.");
  const { error } = await supabase.auth.updateUser({ password: password.data });
  if (error) fail("/reset-password", "Password could not be updated. Request a new reset link.");
  redirect("/dashboard?message=Password+updated.");
}

export async function updateProfile(formData: FormData) {
  const displayName = z.string().trim().min(1).max(80).safeParse(formData.get("display_name"));
  if (!displayName.success) return fail("/settings", "Display name must be between 1 and 80 characters.");
  const supabase = await createClient();
  const { data: claimsData, error: claimsError } = await supabase.auth.getClaims();
  const claims = claimsData?.claims;
  const subject = claims?.sub;
  if (claimsError || !subject) return fail("/login", "Please sign in again.");
  const { data: updatedProfile, error } = await supabase.from("user_profiles").update({ display_name: displayName.data, updated_at: new Date().toISOString() }).eq("id", subject).select("id").maybeSingle();
  if (error || !updatedProfile) fail("/settings", "Profile could not be saved. Check that the database migration has been applied.");
  redirect("/settings?message=Profile+saved.");
}
