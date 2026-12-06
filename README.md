# PURINE AI TRADER

**THINK. ANALYSE. TRADE.**

Authenticated Next.js application for evidence-based market analysis and manually confirmed or explicitly armed session-scoped Deriv Demo Rise/Fall execution. Paper trading endpoints are removed from the main app. Real-account trading remains disabled. Market data uses Deriv's public WebSocket endpoint. Deriv account access uses OAuth 2.0 Authorization Code with PKCE; the access token is exchanged and retained server-side in an encrypted, HttpOnly cookie. OAuth has no refresh token, so expired authorization requires reconnecting through Deriv.

## Local setup

Requirements: Node.js 22.11+ and npm.

```powershell
cd "C:\Users\purin\Downloads\New folder\purine-ai-trading-intelligence"
npm install
Copy-Item .env.example .env.local
```

Fill `.env.local` as described below, then run `npm run dev` and open http://localhost:3000.

## Supabase: separate project and authentication

The production project for this repository is `ntyqrokemospkfkszurd`. The linked production database currently has migrations `20261205000000` through `20261205110000` applied. Install dependencies, authenticate the Supabase CLI in a local terminal, and link this checkout:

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

Before deploying the current Demo purchase endpoint or arming Demo automation, apply migration `20261205120000_demo_purchase_stop_guard.sql` using the migration list and dry-run steps above. The purchase endpoint calls the new service-only RPC and fails closed until that migration exists. The RPC locks the user's risk row and checks the Demo emergency stop atomically before it consumes a proposal.

Set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` from this project in local and Vercel environments. A legacy anon key is accepted as a fallback. Set `SUPABASE_SECRET_KEY` only on the server for the Deriv identity/session bridge. It bypasses RLS and must never use a `NEXT_PUBLIC_` variable.

Set the server-only `OPENAI_API_KEY` to enable Trade page visual screen analysis. `OPENAI_VISION_MODEL` optionally selects a vision-capable Responses API model and defaults to `gpt-4.1-mini`. The user must first choose a screen, window, or tab in the browser's `getDisplayMedia` prompt. While sharing, silent JPEG frames are sent approximately every 15 seconds to the configured OpenAI API with Responses storage disabled; the application does not persist screenshots. The Trade page warns users to hide credentials and personal information. Stop sharing or close the selected surface to stop frame capture. Do not configure this key with a `NEXT_PUBLIC_` prefix.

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

The OAuth request asks for Deriv's `trade` scope because the documented `GET /trading/v1/options/accounts` endpoint requires it to list Options accounts. Actual purchases are implemented only through a separate account-scoped Demo WebSocket endpoint, behind verified Demo-account checks, database risk guards, an expiring proposal, and an explicit confirmation. There is no Real-account order URL or Live purchase route. The OAuth token is encrypted at rest in an HttpOnly cookie and is never returned by an app API route or written to logs. Account API output is allowlisted before it reaches the browser. Disconnect removes the local token; OAuth credentials expire according to Deriv's `expires_in`, and must be reauthorized because Deriv does not issue refresh tokens to third-party apps.

Public market data works without OAuth configuration. Account information remains disconnected until a real Deriv OAuth authorization succeeds.

## Production deployment

The connected GitHub repository is `https://github.com/purinekaka70-svg/PURINE-AI-TRADER`. Vercel production is `https://purine-ai-trader.vercel.app`; a deployment can be created from this checkout with the Vercel CLI when GitHub credentials are unavailable. Configure the environment variables from `.env.example` for Production and Preview as appropriate. Update Supabase Site URL/Redirect URLs and the Deriv OAuth redirect URI to the exact HTTPS Vercel callback. Keep `DERIV_TOKEN_ENCRYPTION_KEY` and `SUPABASE_SECRET_KEY` server-only. The latter is required for the Deriv identity bridge and must never be exposed to client code.

## Current implementation status

- Supabase email/password registration, verification, login, password reset, logout, protected dashboard, and profile settings are implemented.
- Direct Deriv OAuth login provisions or resolves a Supabase Auth user from server-verified account identifiers and issues a Supabase session server-side. A user completed a successful sign-in on Vercel production on 2026-12-05 after the identity backfill fix in commit `33aae77`.
- Email users can link Deriv without changing their internal Supabase user. `external_identities` and `broker_connections` are user-scoped; external identity mapping is writable only by the server and serialized by a database function to prevent concurrent duplicate mappings.
- Deriv public symbol discovery and live tick WebSocket subscription with reconnect are implemented.
- The dashboard includes an interactive Lightweight Charts candlestick chart, Deriv historical OHLC requests for 1m/5m/15m/30m/1h, live candle updates from real ticks, visible timeframe controls, analysis/risk lines, and recorded signal markers. Signal markers carry their signal ID; confirmed Demo entry/settlement markers carry the actual Deriv contract ID and stored trade linkage. Tested against Deriv's production public WebSocket on `1HZ100V`: active-symbol discovery succeeded, all five timeframe granularities returned real candles, successive one-minute history windows yielded over 10,000 unique bars across six responses, and a live tick subscription returned a real quote. Production OAuth login has since succeeded; this does not verify the authenticated market dashboard or Demo purchase path.
- Deriv OAuth PKCE authorization and server-side account retrieval are implemented. Production health confirms the required configuration; the user completed Deriv sign-in successfully. No authorized Demo purchase or settlement has been confirmed yet.
- Current account panel shows verified Demo account balance when Deriv's account-scoped Demo WebSocket returns it; balance retrieval failure is shown as unavailable.
- The deterministic analysis engine requires at least 40 ticks and 30 valid real candles before it can emit RISE/FALL. It checks aligned tick trend and momentum, EMA(9/21), RSI(14), ATR, recent candle structure, volatility expansion, outlier returns, and stored one-hour/one-day changes when available. Missing, conflicting, extreme, or stale evidence results in WAIT. Its score is uncalibrated, never a probability or statistical confidence.
- The scanner now adds price-only BOS/CHOCH, equal-high/low liquidity clusters, wick-and-close liquidity sweeps, unfilled fair-value gaps, and opposing-candle order blocks after a structure break. It draws these zones on the chart and uses them as setup confluence. Per-setup quality is a transparent uncalibrated points score, not a confidence probability; reward/risk is based on underlying price distances, not the Deriv Options payout or a broker-side stop order. Deriv candle history has no genuine traded volume; tick counts are not used as volume.
- Evaluations are stored per user and market. Directional hit rate is counted only after 10 subsequent stored ticks and is labeled as directional accuracy, not profit, returns, or trade win rate. WAIT records are excluded from directional accuracy.
- Deriv ticks and candles used for persisted analysis are fetched by server-side requests to Deriv, not trusted from browser-submitted price payloads. The server stores verified source markers; direct authenticated writes to the market, candle, signal, and risk-event tables are revoked by migration `20261205080000`. Historical candles are stored in bounded batches for up to seven days where Deriv provides them. Signals created before server verification remain excluded from directional performance and cannot be executed.
- The market-history route deduplicates observations; signal outcomes use observation sequence IDs so observations in the same second are not silently skipped. At the last production check, `supabase migration list --linked` showed migrations `20261205000000` through `20261205110000` matching local and remote.
- The selected market is stored in the signed-in user's settings. The trading journal stores private analysis notes and user-reported manual trade outcomes; it does not claim broker verification or execute trades.
- The historical tick benchmark compares three fixed tick-only rules on a single chronological 70%/30% split. It is not repeated walk-forward validation and does not replay live candle confirmation. Its outcome is directional accuracy, not Deriv contract P/L; payout, fees, slippage, and execution are not modeled.
- The analyzer is a transparent rules engine, not a trained AI model. Performance has not been evaluated on a representative historical dataset and must not be used as evidence of profitability.
- Deriv Demo execution is manual and two-step: request a fresh verified signal and real broker proposal, review account/direction/stake/payout/duration/expiry, then explicitly confirm the purchase. Confirmation re-verifies the same Demo account, atomically consumes the unexpired proposal, and submits one buy request. Only a verified Deriv purchase response with a contract ID creates a trade or chart entry marker. An uncertain response is blocked from retry and can be reconciled against Deriv's statement. Contract status and realized P/L are recorded only from Deriv. Per-user database risk limits and an emergency stop are checked before a proposal is reserved. No real-account WebSocket URL or order path is used.
- **Automate Intelligently** is a user-armed, Demo-only session loop in the Trade page. It requires a verified Demo account, enabled limits, a live market feed, a fresh verified signal, and a current RISE/FALL decision. While screen sharing is active, a fresh cross-verified screen observation is also required. It requests a broker proposal and purchases through the existing account-verified Demo route; it does not bypass stake, daily loss, drawdown, open-contract, cooldown, duplicate-signal, proposal-expiry, or uncertainty guards. It sends no order until the user explicitly arms it, stops on context changes or uncertain purchase responses, and ends when the Trade component closes. It is not an unattended worker. Migration `20261205120000_demo_purchase_stop_guard.sql` is required for atomic emergency-stop enforcement at purchase time.
- Trade page screen observation is user initiated and uses browser screen capture with audio disabled. Frames are resized and sent transiently to the server-side vision route; no screenshot or visual observation is stored. The route asks the vision model to avoid credentials, validates structured output, then fetches canonical Deriv ticks/candles and runs the same deterministic analysis engine. A mismatch in market, timeframe, Demo mode, visible stake/currency, visible quote, visual trend, candle pattern, model confidence, or data freshness forces WAIT. When sharing is active, only a fresh combined observation may enable the existing manual Demo quote flow; the screen observer cannot submit orders. Visible contract status has no matching authenticated Deriv portfolio reconciliation yet and is displayed as unverified. This feature has not been validated against an actual shared Deriv screen in this workspace; configure `OPENAI_API_KEY` and perform that end-to-end check before relying on it.
- Legacy paper-trading tables/migrations remain only as historical schema; their API routes and dashboard workflow have been removed. Paper results are not included in any visible performance metrics.
- Demo performance is aggregated from all saved confirmed contracts and kept separate per Deriv account and currency. The recent trade list is capped at 100 rows; aggregate totals are not limited to that list. Realized payout is calculated as the confirmed buy price plus Deriv-reported P/L. A zero-P/L expired contract is recorded as breakeven; early sold contracts retain the sold status.
- Browser status refresh is on demand; there is no persistent worker. Close the dashboard and continuous market collection/contract monitoring stops. Do not treat this as unattended production execution.
- This repository integrates Deriv Options Demo only. There is no MT5 adapter or durable background worker yet. Worker-driven execution needs a separately deployed scheduler and a purpose-built secure account-authorization vault; the current browser cookie must not be copied into a worker.

## Verification boundaries

Run `npm run typecheck`, `npm run test:analysis`, and `npm run build` for local verification. The analysis suite covers WAIT gates, directional confirmation, candle validation, longer-horizon disagreement, benchmark holdout behavior, and source-level safeguards for Demo-only confirmed execution. It does not execute SQL against live Postgres. Production Supabase health, migration state, and Deriv OAuth login have been verified. No authorized Demo purchase/settlement has been run as an end-to-end test. `/api/health` reports environment and schema readiness, not broker purchase success. Never send credentials in chat or commit `.env.local`.

The Deriv Demo purchase path uses only the account-scoped Demo OTP WebSocket. End-to-end Demo purchases and settlements have not been verified against an authorized account in this workspace. Migration `20261205100000` adds expiring proposal states and one-time purchase confirmation.

Vercel can host the web application and bounded API requests. Open Demo contracts are polled every 20 seconds while the dashboard is open; continuous collection and unattended Demo monitoring require a durable worker deployed independently from Vercel serverless requests. No such worker is implemented or deployed. The worker would need the project's server-only Supabase credentials, a durable scheduler/queue, and an operational secret store for Deriv authorization; do not copy the browser's encrypted cookie or a user token into a shared worker. Migrations `20261205040000` through `20261205110000` add verified market storage, signal sequencing, isolated historical paper schema, guarded Demo contract recording, server-verified market-data permissions, purchase reconciliation, the proposal/confirmation state machine, and account-scoped Demo performance totals. At the last production check, all 12 then-existing migrations were applied on 2026-12-05 and local/remote histories matched. Migration `20261205120000_demo_purchase_stop_guard.sql` is new and has not been applied remotely from this workspace; review its dry-run before deploying the current purchase endpoint or using automation.
