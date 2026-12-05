# PURINE AI TRADER

**THINK. ANALYSE. TRADE.**

Authenticated Next.js application for personal market analysis. The app has no trade execution. Market data uses Deriv's official public WebSocket endpoint. Deriv account access uses OAuth 2.0 Authorization Code with PKCE; the access token is exchanged and retained server-side in an encrypted, HttpOnly cookie. OAuth has no refresh token, so expired authorization requires reconnecting through Deriv.

## Local setup

Requirements: Node.js 20.9+ and npm.

```powershell
cd "C:\Users\purin\Downloads\New folder\purine-ai-trading-intelligence"
npm install
Copy-Item .env.example .env.local
```

Fill `.env.local` as described below, then run `npm run dev` and open http://localhost:3000.

## Supabase: separate project and authentication

1. Create a new Supabase project dedicated to this app.
2. Run the SQL files in `supabase/migrations` in timestamp order in its SQL Editor. `supabase/schema.sql` is the consolidated schema for a fresh project.
3. Set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in `.env.local`. A legacy anon key can be used as a fallback. Set `SUPABASE_SECRET_KEY` only on the server for secure Deriv identity mapping/session issuance. It bypasses RLS and must never use a `NEXT_PUBLIC_` variable.
4. In Supabase Auth URL Configuration, set Site URL to `http://localhost:3000` for local work and add `http://localhost:3000/auth/confirm` to Redirect URLs. For production, set the Vercel domain as Site URL and add its `/auth/confirm` URL.
5. Use Supabase email confirmation. For SSR token-hash confirmation, update the Confirm signup template link to `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email`. The reset email must use the same route with `type=recovery` and `next=/reset-password`.

Tables have RLS enabled and user-scoped policies. Authenticated private pages verify claims on the server, and the Supabase middleware refreshes cookie sessions.

Subscription state lives separately in `user_subscriptions`; users can read their own plan but only the server can write entitlements. New Auth users receive the `free` plan by database trigger. Payment processing, plan enforcement, and admin subscription tools are not implemented yet.

## Authentication providers

The login page supports **Continue with Deriv** and **Continue with Email**. Email accounts use Supabase email/password authentication, verification, and password recovery. A Deriv-only user does not need an email or PURINE AI password. The Deriv OAuth callback verifies the PKCE state, exchanges the code on the server, and confirms identity by fetching account identifiers from Deriv's authenticated Options accounts endpoint. Deriv's documented OAuth response has no OIDC ID token or userinfo endpoint; PURINE AI therefore treats the returned account IDs as verified account-level identities and maps all authorized account IDs to one internal Supabase user. Identity claims and broker rows are written through a service-only database function/client, with unique provider/account constraints and conflict checks. Linked email users retain their original Supabase user and gain Deriv as a connected broker.

For a first Deriv-only login, a server-only Supabase Admin API call provisions an internal confirmed Auth user with a non-routable `.invalid` email alias. PURINE AI never displays that alias or asks the user to access it. A one-use Supabase magic-link token is generated and verified entirely on the server to issue the normal Supabase cookie session. The token is not sent by email or returned to the browser. The server-only `SUPABASE_SECRET_KEY` is required for this bridge; do not configure it as a public variable or share it in chat. If Deriv returns conflicting account mappings, the callback fails closed rather than merging or reassigning identities.

The OAuth request asks only for Deriv's `trade` scope. Deriv's current Options accounts endpoint requires that scope even when used only to verify an account and log in. The token is encrypted in the existing HttpOnly cookie, bound to the internal Supabase user ID, and never exposed to frontend JavaScript. Supabase session cookies are also HttpOnly. A separate email account can connect Deriv from the dashboard; that connection intent is bound to the already authenticated Supabase subject. Sign-out clears the app's local Deriv credential and ends the Supabase session; Deriv's OAuth credential remains valid at Deriv until it expires or is revoked there.

## Deriv live market data and OAuth

### Public prices

After the app loads, the browser opens the documented public stream `wss://api.derivws.com/trading/v1/options/ws/public`, requests `active_symbols`, and subscribes to the selected symbol using `ticks`. No Deriv token is sent for public prices. Reconnect uses bounded exponential backoff and resubscribes. The market selector is populated from the actual response; the chart and recent ticks render only received quotes.

### Candlestick chart

The dashboard requests Deriv `ticks_history` using `style: "candles"`, the selected supported granularity (60, 300, 900, 1800, or 3600 seconds), and a seven-day start boundary. If Deriv caps a response at 2,000 bars, the app requests older time windows until it reaches that boundary or Deriv returns fewer bars; it collapses duplicate candle timestamps and shows only the history Deriv actually returned. Live Deriv ticks update the current OHLC candle in place and create a new bucket only when a real tick arrives. The chart supports crosshair, price/time axes, zoom, touch scaling, and horizontal scroll. Current tick price, tick-derived support/resistance, analysis direction, trend/momentum readings, and stored RISE/FALL signal markers are shown. Signals are marked only where a matching candle exists. No trade-entry/exit markers are shown because this app does not execute or verify trades. Volume is omitted because the current synthetic-index data feed does not provide genuine volume data.

Charts use TradingView Lightweight Charts 5.1 under Apache 2.0. The chart displays the required TradingView attribution/link; see the [official library licensing page](https://www.tradingview.com/free-charting-libraries/).

### Account authorization

1. In the Deriv developer dashboard, register an OAuth 2.0 app and whitelist the exact callback URI: `http://localhost:3000/api/deriv/oauth/callback` locally, and `https://YOUR_VERCEL_DOMAIN/api/deriv/oauth/callback` in production.
2. Add `DERIV_CLIENT_ID` (the registered OAuth app ID) and the matching `DERIV_REDIRECT_URI` to `.env.local` and Vercel server-side environment variables. The documented PKCE code exchange does not require a client secret. Never configure a Deriv password or PAT in this application.
3. Generate a separate encryption key for this app in PowerShell:

   ```powershell
   [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
   ```

   Save the output as `DERIV_TOKEN_ENCRYPTION_KEY`. Keep the same key across production instances; do not commit it. If rotated, users must reconnect Deriv.

4. Set `NEXT_PUBLIC_SITE_URL` to `http://localhost:3000` locally and the HTTPS Vercel origin in production.
5. Sign in to PURINE AI TRADER, choose **Connect Deriv securely**, and approve the Deriv consent page.

The OAuth request asks for Deriv's `trade` scope because the documented `GET /trading/v1/options/accounts` endpoint requires it to list the Options accounts. This app contains no order, buy, sell, or trade WebSocket requests. The OAuth token is encrypted at rest in an HttpOnly cookie and is never returned by an app API route or written to logs. Account API output is allowlisted before it reaches the browser. Disconnect removes the local token; OAuth credentials expire according to Deriv's `expires_in`, and must be reauthorized because Deriv does not issue refresh tokens to third-party apps.

Public market data works without OAuth configuration. Account information remains disconnected until a real Deriv OAuth authorization succeeds.

## Production deployment

Push this folder to the GitHub repository `purine-ai-trading-intelligence`, import it into Vercel, and configure the environment variables from `.env.example` for Production and Preview as appropriate. Update Supabase Site URL/Redirect URLs and the Deriv OAuth redirect URI to the exact HTTPS Vercel callback. Keep `DERIV_TOKEN_ENCRYPTION_KEY` and `SUPABASE_SECRET_KEY` server-only. The latter is required for the Deriv identity bridge and must never be exposed to client code.

## Current implementation status

- Supabase email/password registration, verification, login, password reset, logout, protected dashboard, and profile settings are implemented.
- Direct Deriv OAuth login now provisions or resolves a Supabase Auth user from server-verified account identifiers, issues a Supabase session server-side, and supports repeat sign-in. This identity bridge has not been tested against configured Supabase/Deriv accounts in this workspace.
- Email users can link Deriv without changing their internal Supabase user. `external_identities` and `broker_connections` are user-scoped; external identity mapping is writable only by the server and serialized by a database function to prevent concurrent duplicate mappings.
- Deriv public symbol discovery and live tick WebSocket subscription with reconnect are implemented.
- The dashboard includes an interactive Lightweight Charts candlestick chart, Deriv historical OHLC requests for 1m/5m/15m/30m/1h, live candle updates from real ticks, visible timeframe controls, analysis/risk lines, and recorded signal markers. Tested against Deriv's production public WebSocket on `1HZ100V`: active-symbol discovery succeeded, all five timeframe granularities returned real candles, successive one-minute history windows yielded over 10,000 unique bars across six responses, and a live tick subscription returned a real quote. This confirms the public data contract; it does not verify the authenticated Supabase dashboard flow in this workspace.
- Deriv OAuth PKCE authorization and server-side account retrieval are implemented, but require a registered OAuth client ID and have not been live-tested in this restricted workspace.
- Current account panel shows returned Options account identifiers/types/currencies only; it does not request or display balance.
- A deterministic analysis engine runs over the live tick window for trend, momentum, volatility, support/resistance, and outlier checks. It defaults to WAIT until 40 ticks are available. Its rule score is explicitly uncalibrated and is never presented as probability or statistical confidence.
- Evaluations are stored per user and market. Directional hit rate is counted only after 10 subsequent stored ticks and is labeled as directional accuracy, not profit, returns, or trade win rate. WAIT records are excluded from directional accuracy.
- The market-history insert route deduplicates identical user/market/time/price observations and resolves signal outcomes from later stored ticks. Apply all migrations in timestamp order before using persistence, identity mapping, and performance history.
- The selected market is stored in the signed-in user's settings. The trading journal stores private analysis notes and user-reported manual trade outcomes; it does not claim broker verification or execute trades.
- A walk-forward backtest compares three fixed rule configurations on each user's stored market ticks, selects only on the first 70% training segment, and reports the later 30% holdout separately. Reports are saved under RLS. This is directional hit-rate analysis, not Deriv contract P/L; it does not change live decisions.
- The analyzer is a transparent rules engine, not a trained AI model. Performance has not been evaluated on a representative historical dataset and must not be used as evidence of profitability.
- No automated trading is implemented.

## Verification boundaries

The public Deriv market stream and OHLC candle requests were tested against Deriv's production WebSocket: active symbols were returned, 1m/5m/15m/30m/1h requests all returned real candles, a seven-day one-minute history range returned over 10,000 unique candles across six responses, and a live tick subscription produced an actual quote. Supabase authentication/database and Deriv OAuth/account details cannot be tested until valid project/OAuth configuration is installed. `/api/health` reports whether the required environment is configured; successful configuration still requires a real sign-in and Deriv consent flow. Never send credentials in chat or commit `.env.local`.

The official Deriv Options flow uses an account-scoped OTP URL to connect to either the demo or real WebSocket. Proposals are fetched before buying, open contracts are monitored, and early sell/contract updates are available only where contract flags/types support them. No trade execution path is enabled in PURINE AI TRADER yet; demo execution must be tested against a real Deriv demo account before any such stage is reported as working. Real-account execution remains outside the current implementation.

The Vercel deployment is suitable for the web application and bounded API jobs. A continuously operating trading process must use a durable worker with reconnect/recovery and a deployment lifecycle independent of browser sessions; serverless invocations have maximum durations and scale with requests. That worker is not yet implemented or deployed.
