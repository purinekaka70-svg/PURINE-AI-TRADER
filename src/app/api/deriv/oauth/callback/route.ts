import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { DERIV_TOKEN_COOKIE, sealDerivToken } from "@/lib/deriv/token-cookie";
import { parseVerifiedDerivAccounts } from "@/lib/deriv/accounts";
import { DerivIdentityError, resolveDerivIdentity } from "@/lib/deriv/identity";

export const dynamic = "force-dynamic";
const verifierCookie = "purine_deriv_pkce";
const stateCookie = "purine_deriv_state";
type OAuthState = { state?: string; subject?: string | null; intent?: "login" | "connect" };

export async function GET(request: NextRequest) {
  const configuredOrigin = process.env.NEXT_PUBLIC_SITE_URL;
  const origin = configuredOrigin ? new URL(configuredOrigin).origin : request.nextUrl.origin;
  const intentFromCookie = (): OAuthState | null => {
    try { const value = request.cookies.get(stateCookie)?.value; return value ? JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as OAuthState : null; }
    catch { return null; }
  };
  const state = intentFromCookie();
  const intent = state?.intent === "login" ? "login" : "connect";
  const go = (error?: string, connected = false) => {
    const destination = intent === "login" ? `/login${error ? `?error=${encodeURIComponent(error)}` : "?message=Deriv+account+verified.+You+are+signed+in."}` : `/dashboard${error ? `?deriv_error=${encodeURIComponent(error)}` : connected ? "?deriv_connected=1" : ""}`;
    const response = NextResponse.redirect(new URL(destination, origin));
    response.cookies.delete(verifierCookie);
    response.cookies.delete(stateCookie);
    return response;
  };

  const code = request.nextUrl.searchParams.get("code");
  const incomingState = request.nextUrl.searchParams.get("state");
  const verifier = request.cookies.get(verifierCookie)?.value;
  if (request.nextUrl.searchParams.has("error")) return go("Deriv authorization was cancelled or declined.");
  if (!code || code.length > 2048 || !incomingState || !state?.state || incomingState !== state.state || !verifier || (state.intent !== "login" && state.intent !== "connect")) return go("Deriv authorization could not be verified. Start again from PURINE AI TRADER.");

  const supabase = await createClient();
  const { data: claimsData } = await supabase.auth.getClaims();
  const claims = claimsData?.claims;
  if (intent === "connect" && (!claims?.sub || state.subject !== claims.sub)) return go("Your PURINE AI session changed during Deriv authorization. Sign in again and retry.");
  if (intent === "login" && state.subject !== null) return go("Invalid Deriv login state.");

  const clientId = process.env.DERIV_CLIENT_ID;
  const redirectUri = process.env.DERIV_REDIRECT_URI;
  if (!clientId || !redirectUri) return go("Deriv OAuth is not configured on the server.");
  try {
    const tokenBody = new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: redirectUri });
    const tokenResponse = await fetch("https://auth.deriv.com/oauth2/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: tokenBody, cache: "no-store", signal: AbortSignal.timeout(15000) });
    if (!tokenResponse.ok) return go("Deriv did not approve the authorization exchange. Check the registered callback URL and try again.");
    const tokenPayload: unknown = await tokenResponse.json();
    if (!tokenPayload || typeof tokenPayload !== "object") return go("Deriv returned an invalid authorization response.");
    const tokenData = tokenPayload as { access_token?: unknown; expires_in?: unknown };
    if (typeof tokenData.access_token !== "string" || tokenData.access_token.length > 4096 || typeof tokenData.expires_in !== "number" || !Number.isFinite(tokenData.expires_in) || tokenData.expires_in <= 0) return go("Deriv returned an incomplete authorization response.");

    const accountsResponse = await fetch("https://api.derivws.com/trading/v1/options/accounts", { headers: { authorization: `Bearer ${tokenData.access_token}`, accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(12000) });
    if (!accountsResponse.ok) return go(accountsResponse.status === 401 || accountsResponse.status === 403 ? "Deriv could not verify account access. Confirm your app allows the required trade scope and authorize again." : "Deriv account verification is temporarily unavailable.");
    const verifiedAccounts = parseVerifiedDerivAccounts(await accountsResponse.json());
    if (!verifiedAccounts.length) return go("Deriv authorization succeeded, but no verifiable trading account identifiers were returned.");

    let userId: string;
    if (intent === "login") {
      const identity = await resolveDerivIdentity(verifiedAccounts, undefined, true);
      if (!identity.tokenHash) return go("Could not issue the Supabase application session for this Deriv identity.");
      await supabase.auth.signOut({ scope: "local" });
      const { data: session, error: sessionError } = await supabase.auth.verifyOtp({ token_hash: identity.tokenHash, type: "magiclink" });
      if (sessionError || session.user?.id !== identity.userId) return go("Deriv account was verified, but PURINE AI could not establish the application session. Retry sign-in.");
      userId = identity.userId;
    } else {
      userId = claims!.sub as string;
      await resolveDerivIdentity(verifiedAccounts, userId);
    }

    const expiresAt = Date.now() + tokenData.expires_in * 1000;
    const sealed = sealDerivToken(tokenData.access_token, expiresAt, userId);
    const secure = new URL(redirectUri).protocol === "https:";
    const response = go(undefined, intent === "connect");
    response.cookies.set(DERIV_TOKEN_COOKIE, sealed, { httpOnly: true, secure, sameSite: "lax", path: "/", maxAge: Math.min(tokenData.expires_in, 60 * 60 * 24 * 30) });
    return response;
  } catch (error) {
    return go(error instanceof DerivIdentityError ? error.message : "Deriv sign-in could not be completed. No application session was issued.");
  }
}
