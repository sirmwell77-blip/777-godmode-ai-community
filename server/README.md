# Persistent auto engine setup

The Netlify dashboard now has a Persistent Auto Engine panel. The engine is a separate FastAPI service designed to run continuously on Render and persist session state in PostgreSQL.

## Deploy
1. In Render, create a Blueprint from this repository, branch main, file render.yaml.
2. Review the proposed web service and PostgreSQL resources and their paid plans before approving the first sync.
3. Set DERIV_APP_ID on the Render web service to the app ID registered with Deriv.
4. Keep TOKEN_ENCRYPTION_KEY private. Render generates it; the server derives a Fernet encryption key from it.
5. After the service deploys, copy its HTTPS URL.

## Connect the Netlify dashboard
In Netlify site environment variables, add NEXT_PUBLIC_AUTO_ENGINE_URL with the Render HTTPS URL (no trailing slash), then trigger a new Netlify production deploy. The server APP_ORIGIN must match the exact Netlify site origin.

## Runtime behavior
- Demo account only. The API verifies account ownership and account_type against Deriv before saving credentials.
- Deriv OAuth access and refresh tokens are encrypted in PostgreSQL; browser controls use a separate random engine key.
- The service rechecks the selected account before starting, requests an OTP URL, and maintains the authenticated Deriv WebSocket server-side.
- Market scanning runs server-side. It requires positive payout-adjusted expected value and a 95% Wilson lower bound above the break-even probability, then requests a fresh proposal before each purchase.
- One contract at a time. The worker stores each contract ID before monitoring it and resumes monitoring after a service restart.
- Session TP/SL use realized P/L from contracts that have settled. An already-open contract is monitored to settlement; the engine then stops before another purchase if a limit was reached. These are not guaranteed early-close orders.
- A Deriv/API/database outage moves the session to PAUSED. It does not blindly continue buying.
- Do not enable real-account execution. The server schema and account checks deliberately reject real accounts.

## Important limitations
OAuth access tokens are only usable while valid. The service attempts a refresh using the refresh token stored by the existing OAuth flow; if Deriv does not provide a valid refresh token or rejects refresh, the engine pauses and requires reconnecting. Continuous execution also depends on Render service availability and a stable Deriv connection. Use paid always-on compute and a paid database for unattended sessions.
