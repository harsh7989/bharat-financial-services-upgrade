# Netlify Deployment Guide — Bharat Financial Services

## Target Repository & Branch Hygiene
- Target GitHub repository: `https://github.com/harsh7989/bharat-financial-services-upgrade`
- Target app directory: `upgraded/bfs-production-upgrade/`
- Review branch: `production-upgrade-review`
- Open **PR #28** is **not** modified, closed, or overwritten by this archive. Review and compare carefully before merging anything.

## 1. Extract into Review Branch
1. Unzip `bfs-netlify-ready.zip` into a clean clone of `bharat-financial-services-upgrade` on a review branch (it already carries the `upgraded/bfs-production-upgrade/` prefix).
2. Confirm no `.env`, `.env.local`, service-account JSON, or private screenshots were added.
3. Run verification from `upgraded/bfs-production-upgrade/`:
   ```bash
   npm ci
   npm run check
   npm test
   npm audit --audit-level=high
   npm run build
   ```

## 2. Configure Netlify
- **Base directory:** `upgraded/bfs-production-upgrade`
- **Build command:** `npm run build`
- **Publish directory:** `dist`
- **Functions directory:** `netlify/functions`
- **Node version:** `24` (pinned in `netlify.toml`; Firebase dependencies require Node `24.12.0` or newer).
- Add every required environment variable listed in `NETLIFY_ENVIRONMENT_VARIABLES.md`.
- Remove any legacy `CASHFREE_*` or `YOUPI_*` environment variables.

## 3. Routing & Serverless Architecture
`netlify.toml` ensures:
1. `/api/*` rewrites to `/.netlify/functions/api/:splat` (`status = 200`, `force = true`) **before** any SPA fallback.
2. `/pay/*` serves `/index.html` for public Direct UPI customer checkout links.
3. `/*` falls back to `/index.html` last.

## 4. Direct UPI Webhook Endpoint
Point your standalone VPS gateway (`DEFAULT_APP_WEBHOOK_URL` in `~/direct-upi-gateway/.env`) to:
```
https://bharatfinance.capital/.netlify/functions/upi-webhook
```
Keep `UPI_API_KEY` and `UPI_WEBHOOK_SECRET` identical between Netlify and the VPS `.env`.

## 5. Post-Deploy Smoke Checks
1. `GET https://bharatfinance.capital/api/auth/config` → `{ "mode": "live", "serverConfigured": true, ... }`
2. `GET https://bharatfinance.capital/api/health` → `{ "ok": true, "mode": "live" }`
3. Unauthenticated `GET https://bharatfinance.capital/api/leads` → HTTP `401`
4. Open Admin → **Payments & UPI** → **Credits & Health** → confirm `pay-api.bharatfinance.capital` is reachable and IMAP is connected.
5. Run a ₹1–₹2 test link payment on FamApp before switching `UPI_MODE=live` and `UPI_MERCHANT_VPA` to PNB.
