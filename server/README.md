# Persistent demo auto engine (Railway)

This directory is a separate FastAPI service. Deploy it as a **second Railway service** from the same GitHub repository; do not change the existing Next.js dashboard service.

## Railway service setup

1. In the Railway project, create a new service from the GitHub repository `sirmwell77-blip/777-godmode-ai-community`, branch `main`.
2. In the new service's Settings, set **Root Directory** to `/server`.
3. Railway reads `railway.json` in this directory. It installs `requirements.txt`, starts Uvicorn, checks `/healthz`, and restarts on failure.
4. Add these service variables (never commit secrets):
   - `DATABASE_URL`: the Neon pooled PostgreSQL connection string already configured on the dashboard service.
   - `DERIV_APP_ID`: the Deriv application ID used by the dashboard.
   - `TOKEN_ENCRYPTION_KEY`: a long random secret generated for this engine only. Keep it private; changing it makes stored encrypted credentials unreadable, so reconnect the demo account after key rotation.
   - `APP_ORIGIN`: the exact public dashboard origin, currently `https://777-godmode-ai-community-production.up.railway.app` (no trailing slash).
5. Generate a public domain for the new engine service. Save its HTTPS origin. The dashboard must later receive it as `NEXT_PUBLIC_AUTO_ENGINE_URL`; that frontend integration is a separate step and is not yet enabled.

## Health check

After deployment, open `https://YOUR-ENGINE-DOMAIN/healthz`. Expected response:

```json
{"status":"ok","engine":"persistent-demo","live_trading_enabled":false}
```

The health check runs `SELECT 1` against Neon. A successful Railway build alone does not prove database connectivity.

## Runtime safeguards

- Demo accounts only. The API verifies the Deriv account and rejects real accounts.
- OAuth access and refresh tokens are encrypted in PostgreSQL; the dashboard receives a separate random engine key.
- The worker scans server-side, checks payout-adjusted expected value and the 95% Wilson lower confidence bound, then requests a fresh proposal before each purchase.
- One contract at a time. Contract IDs and session state are persisted before monitoring; sessions can recover after a worker restart.
- TP/SL are session-level realized-P/L stop conditions. An already-open contract is monitored to settlement; these are **not** guaranteed early-close orders.
- A Deriv, database, or WebSocket error pauses the session rather than blindly buying again.
- Martingale is disabled by default and bounded by API validation (maximum 3 recovery steps and 2x multiplier). Keep it off during initial testing.
- Live-account execution is disabled. Do not enable it.

## Important limitations

A continuously running service still depends on Railway service availability, Neon availability/quotas, and Deriv authorization. OAuth refresh depends on Deriv issuing a usable refresh token. If refresh is rejected or unavailable, the worker pauses and requires a fresh demo connection. Test with a demo account and small stakes before considering unattended use.
