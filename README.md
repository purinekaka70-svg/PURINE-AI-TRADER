# PURINE AI TRADER

**THINK. ANALYSE. TRADE.**

Authenticated Next.js application for evidence-based market analysis and manually confirmed Deriv Demo Rise/Fall execution. Paper trading endpoints are removed from the main app. Real-account trading remains disabled. Market data uses Deriv's public WebSocket endpoint. Deriv account access uses OAuth 2.0 Authorization Code with PKCE; the access token is exchanged and retained server-side in an encrypted, HttpOnly cookie. OAuth has no refresh token, so expired authorization requires reconnecting through Deriv.

## Local setup

Requirements: Node.js 22.11+ and npm.

```powershell
cd "C:\Users\purin\Downloads\New folder\purine-ai-trading-intelligence"
npm install
Copy-Item .env.example .env.local
```

Fill `.env.local` as described below, then run `npm run dev` and open http://localhost:3000.

## Supabase: separate project and authentication

The production project for this repository is `ntyqrokemospkfkszurd`. Install dependencies, authenticate the Supabase CLI in a local terminal, and link this checkout:

```powershell
npm install
npx supabase login
npx supabase link --project-ref ntyqrokemospkfkszurd
```

The CLI may request the project's database password in the terminal. Do not put it in this repository, a command argument, or chat. Before changing a remote database, inspect its migration history and preview the pending SQL:

```powershell
npx supabase migration list --remote
npx supabase db push --dry-run
```

Only apply the changes after the dry run shows the expected timestamped migrations and no unexpected schema drift:

```powershell
npx supabase db push
```

The SQL files in `supabase/migrations` are the source of truth. `supabase/schema.sql` is a consolidated reference for a fresh project, not an additional script to run after migrations. To preview and apply the hosted Auth settings declared in `supabase/config.jsonc`, use `npx supabase config diff` and then `npx supabase config push`; review the diff before accepting it. The config sets the production site URL, local and production confirmation redirects, ten-character minimum passwords, and email verification.

Set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` from this project in local and Vercel environments. A legacy anon key is accepted as a fallback. Set `SUPABASE_SECRET_KEY` only on the server for the Deriv identity/session bridge. It bypasses RLS and must never use a `NEXT_PUBLIC_` variable.

For hosted email verification, in Supabase Auth URL Configuration, set Site URL to `https://purine-ai-trader.vercel.app` and allow `https://purine-ai-trader.vercel.app/auth/confirm` plus `http://localhost:3000/auth/confirm`. In the hosted Auth email templates, use `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email` for confirmation. The password recovery template must route to `/auth/confirm?token_hash={{ .TokenHash }}&type=recovery&next=/reset-password`. Supabase's default hosted SMTP is rate-limited; configure a production SMTP provider before relying on signup and recovery email delivery.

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

The dashboard requests Deriv `ticks_history` using `style: "candles"`, the selected supported granularity (60, 300, 900, 1800, or 3600 seconds), and a seven-day start boundary. Live Deriv ticks update the current OHLC candle only when an actual tick arrives. The interactive chart shows tick-derived support/resistance, recorded AI signal markers, and contract markers only after a Deriv purchase confirmation with a stored contract ID. Volume is omitted because the current synthetic-index feed does not provide genuine volume data.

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
- Current account panel shows verified Demo account balance when Deriv's account-scoped Demo WebSocket returns it; balance retrieval failure is shown as unavailable.
- The deterministic analysis engine requires at least 40 ticks and 30 valid real candles before it can emit RISE/FALL. It checks aligned tick trend and momentum, EMA(9/21), RSI(14), ATR, recent candle structure, volatility expansion, outlier returns, and stored one-hour/one-day changes when available. Missing, conflicting, extreme, or stale evidence results in WAIT. Its score is uncalibrated, never a probability or statistical confidence.
- Evaluations are stored per user and market. Directional hit rate is counted only after 10 subsequent stored ticks and is labeled as directional accuracy, not profit, returns, or trade win rate. WAIT records are excluded from directional accuracy.
- Deriv ticks and candles used for persisted analysis are fetched by server-side requests to Deriv, not trusted from browser-submitted price payloads. The server stores verified source markers; direct authenticated writes to the market, candle, signal, and risk-event tables are revoked by migration `20261205080000`. Historical candles are stored in bounded batches for up to seven days where Deriv provides them. Signals created before server verification remain excluded from directional performance and cannot be executed.
- The market-history route deduplicates observations; signal outcomes use observation sequence IDs so observations in the same second are not silently skipped. Apply all migrations in timestamp order before using persistence, Demo execution, identity mapping, and performance history.
- The selected market is stored in the signed-in user's settings. The trading journal stores private analysis notes and user-reported manual trade outcomes; it does not claim broker verification or execute trades.
- The historical tick benchmark compares three fixed tick-only rules on a single chronological 70%/30% split. It is not repeated walk-forward validation and does not replay live candle confirmation. Its outcome is directional accuracy, not Deriv contract P/L; payout, fees, slippage, and execution are not modeled.
- The analyzer is a transparent rules engine, not a trained AI model. Performance has not been evaluated on a representative historical dataset and must not be used as evidence of profitability.
- Deriv Demo execution is manual and two-step: request a fresh verified signal and real broker proposal, review account/direction/stake/payout/duration/expiry, then explicitly confirm the purchase. Confirmation re-verifies the same Demo account, atomically consumes the unexpired proposal, and submits one buy request. Only a verified Deriv purchase response with a contract ID creates a trade or chart entry marker. An uncertain response is blocked from retry and can be reconciled against Deriv's statement. Contract status and realized P/L are recorded only from Deriv. Per-user database risk limits and an emergency stop are checked before a proposal is reserved. No real-account WebSocket URL or order path is used.
- Legacy paper-trading tables/migrations remain only as historical schema; their API routes and dashboard workflow have been removed. Paper results are not included in any visible performance metrics.
- Browser status refresh is on demand; there is no persistent worker. Close the dashboard and continuous market collection/contract monitoring stops. Do not treat this as unattended production execution.

## Verification boundaries

Run `npm run typecheck`, `npm run test:analysis`, and `npm run build` for local verification. The analysis suite covers WAIT gates, directional confirmation, candle validation, longer-horizon disagreement, benchmark holdout behavior, and source-level safeguards for Demo-only confirmed execution. It does not execute SQL against live Postgres. Supabase authentication/database and Deriv OAuth/account details cannot be end-to-end tested until migrations are applied and valid project/OAuth configuration is available. `/api/health` reports environment configuration, not successful sign-in or consent. Never send credentials in chat or commit `.env.local`.

The Deriv Demo purchase path uses only the account-scoped Demo OTP WebSocket. End-to-end Demo purchases and settlements have not been verified against an authorized account in this workspace. Migration `20261205100000` adds expiring proposal states and one-time purchase confirmation.

Vercel can host the web application and bounded API requests. Open Demo contracts are polled every 20 seconds while the dashboard is open; continuous collection and unattended Demo monitoring require a durable worker deployed independently from Vercel serverless requests. No such worker is implemented or deployed. Migrations `20261205040000` through `20261205100000` add verified market storage, signal sequencing, old isolated paper schema, guarded Demo contract recording, server-verified market-data permissions, purchase reconciliation, and the explicit proposal/confirmation state machine. They are present locally but have not been applied to the linked production database from this workspace. Apply migrations in timestamp order using an authenticated Supabase CLI connection and review the migration list first.
