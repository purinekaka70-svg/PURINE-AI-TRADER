import { createHash, randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { assertTokenEncryptionKey } from "@/lib/deriv/token-cookie";

const verifierCookie = "purine_deriv_pkce";
const stateCookie = "purine_deriv_state";

function appOrigin(request: NextRequest) {
  const configured = process.env.NEXT_PUBLIC_SITE_URL;
  return configured ? new URL(configured).origin : request.nextUrl.origin;
}

export async function GET(request: NextRequest) {
  const origin = appOrigin(request);
  const intent = request.nextUrl.searchParams.get("intent") ?? "connect";
  const configurationError = (message: string) => NextResponse.redirect(new URL(intent === "login" ? `/login?error=${encodeURIComponent(message)}` : `/dashboard?deriv_error=${encodeURIComponent(message)}`, origin));
  if (intent !== "login" && intent !== "connect") return NextResponse.redirect(new URL("/login?error=Invalid+Deriv+authentication+request.", origin));
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !(process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)) return NextResponse.redirect(new URL(`/login?error=${encodeURIComponent("Supabase authentication is not configured for this application.")}`, origin));
  const supabase = await createClient();
  const { data: claimsData } = await supabase.auth.getClaims();
  const claims = claimsData?.claims;
  if (intent === "connect" && !claims?.sub) return NextResponse.redirect(new URL("/login?message=Sign+in+before+connecting+Deriv.", origin));
  if (!process.env.SUPABASE_SECRET_KEY && !process.env.SUPABASE_SERVICE_ROLE_KEY) return NextResponse.redirect(new URL(`/login?error=${encodeURIComponent("Deriv sign-in requires the server-only Supabase secret key. Configure it in the deployment environment.")}`, origin));
  const clientId = process.env.DERIV_CLIENT_ID;
  const redirectUri = process.env.DERIV_REDIRECT_URI;
  if (clientId?.toLowerCase().startsWith("pat_")) return configurationError("DERIV_CLIENT_ID is a Personal Access Token. Use the App ID from a registered Deriv OAuth application; keep PATs out of the OAuth client ID setting.");
  if (!clientId || clientId.startsWith("your-") || !redirectUri || redirectUri.startsWith("http://your-") || !process.env.DERIV_TOKEN_ENCRYPTION_KEY) return configurationError("Deriv OAuth configuration is missing.");
  try { assertTokenEncryptionKey(); } catch { return configurationError("Deriv token encryption key is invalid."); }
  let callback: URL;
  try { callback = new URL(redirectUri); } catch { return configurationError("DERIV_REDIRECT_URI must be a complete callback URL."); }
  if (callback.pathname !== "/api/deriv/oauth/callback" || callback.search || callback.hash) return configurationError("Register the exact callback path /api/deriv/oauth/callback in both Vercel and your Deriv OAuth app.");
  if (callback.origin !== origin) return configurationError("Deriv redirect URI must use the same origin as NEXT_PUBLIC_SITE_URL.");
  if (process.env.NODE_ENV === "production" && callback.protocol !== "https:") return configurationError("Production Deriv redirect URI must use HTTPS.");
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(32).toString("base64url");
  const authorize = new URL("https://auth.deriv.com/oauth2/auth");
  authorize.search = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirectUri, scope: "trade", state, code_challenge: challenge, code_challenge_method: "S256" }).toString();
  const response = NextResponse.redirect(authorize);
  const secure = new URL(redirectUri).protocol === "https:";
  const options = { httpOnly: true, secure, sameSite: "lax" as const, path: "/", maxAge: 600 };
  response.cookies.set(verifierCookie, verifier, options);
  response.cookies.set(stateCookie, Buffer.from(JSON.stringify({ state, subject: intent === "connect" ? claims?.sub : null, intent })).toString("base64url"), options);
  return response;
}
