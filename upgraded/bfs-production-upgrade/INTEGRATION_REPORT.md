# Integration Report — BFS Netlify Compatibility & Direct UPI

## Summary
This update makes the current Bharat Financial Services (BFS) application fully deployable on **Netlify + GitHub CI** while keeping the redesigned interface, Firebase Auth/Firestore backend, Filebase private document vault, structured loan televerification/PDF export, and the new **Direct-to-Bank UPI gateway** integration.

> **Important payment note vs. older brief:** Cashfree and YouPI-PG were **intentionally removed** per the owner's later instruction (Cashfree declined the business category; YouPI-PG/CouPI-PG were retired). All active payment workflows now connect to the standalone Direct-to-Bank UPI gateway (`https://github.com/harsh7989/Nonance-upi`, deployed at `https://pay-api.bharatfinance.capital`). Historical Firestore records were left untouched.

---

## 1. Key Changes Made
- **Express app extraction (`server/createApp.ts`)**: Decoupled Express creation from `app.listen()` and Vite dev middleware so the backend can run inside a Netlify serverless function without starting a permanent listener.
- **Netlify serverless entry point (`netlify/functions/api.mjs`)**: Wraps `createBaseApp({ strictProduction: true })` with `serverless-http` and exports `handler`.
- **Static bundler-safe function registry (`server/functionRegistry.ts`)**: Replaced dynamic `pathToFileURL(path.resolve(...))` imports in `server/liveBridge.ts` with static literal `() => import('../netlify/functions/...')` thunks so Netlify's `esbuild` bundles every backend function and shared SDK helper cleanly while keeping Firebase Admin initialization lazy.
- **Strict fail-closed production mode (`server/createApp.ts`, `server/liveBridge.ts`, `server.ts`, `src/api/client.ts`, `src/App.tsx`, `src/components/LoginModal.tsx`)**:
  - Demo accounts, demo session login (`/api/auth/demo-accounts`, `/api/auth/session`), and in-memory seeded data routes are **never registered** when `NETLIFY=true`, `AWS_LAMBDA_FUNCTION_NAME` is set, or `NODE_ENV=production` (unless explicitly overridden outside Netlify).
  - Missing/invalid Firebase credentials in production return HTTP `503` on `/api/health` and all protected `/api/*` endpoints, and `mode: "unconfigured"` on `/api/auth/config` (never `"preview"`).
  - `LoginModal` displays a safe unavailable message when `mode === "unconfigured"` instead of requesting demo accounts.
- **Netlify routing & bundling (`netlify.toml`)**:
  - Added `/api/*` → `/.netlify/functions/api/:splat` (`status = 200`, `force = true`) **ahead** of `/pay/*` and `/*` SPA fallback.
  - Added `included_files = ["netlify/functions/shared/**/*.mjs"]` and preserved `NODE_VERSION = "22"` and security headers (including `pay-api.bharatfinance.capital` CSP).
- **CI / lockfile compatibility (`package.json`, `package-lock.json`)**:
  - Added `syntax:check`, `check`, and `test` scripts while keeping `dev`, `build`, `start`, `lint`, and `test:bfs`.
  - Aligned `esbuild` devDependency (`^0.27.0`) with Vite 8's peer requirement so `npm install` and `npm ci` succeed without `--legacy-peer-deps`.
  - Generated a valid `package-lock.json`.
- **New Netlify adapter test suite (`tests/netlify-api-adapter.test.mjs`)**: Bundles `netlify/functions/api.mjs` with `esbuild` and executes real serverless invocations verifying path normalization, security headers, demo-route removal, and fail-closed `503` responses across core routes.
- **Documentation**: Added `NETLIFY_ENVIRONMENT_VARIABLES.md`, `NETLIFY_DEPLOYMENT.md`, and this `INTEGRATION_REPORT.md`.

---

## 2. How `/api/*` Routes Reach Their Handlers
1. Client sends request to `/api/<route>`.
2. Netlify matches `[[redirects]]` rule `/api/*` → `/.netlify/functions/api/:splat` (`force = true`).
3. `netlify/functions/api.mjs` invokes the `serverless-http` wrapped Express app (`createBaseApp({ strictProduction: true })`).
4. Express path-normalization middleware standardizes `/.netlify/functions/api/...`, `/api/...`, or `/...` to `/api/...`.
5. `server/liveBridge.ts` authenticates Firebase Bearer tokens, checks role/programme/freshness permissions, and dispatches to the statically registered Netlify function in `server/functionRegistry.ts`.
6. Raw webhook bodies (`/api/webhooks/upi` and `/.netlify/functions/upi-webhook`) are preserved via `express.text({ type: () => true })` so HMAC-SHA256 signatures remain intact.

---

## 3. Preserved BFS Features
- Firebase Authentication, custom claims, staff invitations, role/programme isolation, and System Owner bootstrap.
- Firestore collection structure and `firestore.rules` (unchanged).
- Lead creation, search, filtering, updates, assignments, and internal notes restrictions.
- Structured loan telephone verification, questionnaire, and PDF dossier export.
- Private Filebase/S3 document uploads & downloads.
- Direct-to-Bank UPI orders, custom `/pay/<token>` customer checkout links, WhatsApp sharing, unmatched credits inbox, and signed webhooks.
- Audit Center and backup export function.

---

## 4. Verification Results
- `npm run check` (`tsc --noEmit` + Node `--check` on all `.mjs` files in `netlify/functions` and `netlify/functions/shared`): **PASS**
- `npm test` (`tests/direct-upi-bfs.test.mjs` + `tests/netlify-api-adapter.test.mjs`): **12/12 PASS** (including real `esbuild` bundling & invocation of `netlify/functions/api.mjs`)
- `npm run build` (`vite build`): **PASS**
- `npm audit --audit-level=high`: **PASS** (0 high, 0 critical, 0 moderate; 1 low Windows-only `esbuild` dev-server advisory)
- `services/direct-upi-gateway` standalone tests: **29/29 PASS** (already deployed in `harsh7989/Nonance-upi`)
- Legacy `npm run test:bfs` suite: 15 pre-existing legacy source-string tests referencing removed pre-TypeScript `.jsx` files (e.g. `LeadTools.jsx`) remain failing as before; no Direct UPI or Netlify adapter regressions.
- Firebase Auth/Firestore emulator tests (`tests/firestore-rules-emulator.mjs`): not run in this container because Java/Firebase Emulator CLI is not installed here — run in GitHub Actions CI after extraction.

---

## 5. Manual Steps Required
1. Keep **PR #28** untouched until reviewed separately; extract `bfs-netlify-ready.zip` onto `production-upgrade-review` (not directly onto production).
2. Configure all required environment variables listed in `NETLIFY_ENVIRONMENT_VARIABLES.md` inside Netlify (and remove old `CASHFREE_*` / `YOUPI_*` variables).
3. Run `npm ci && npm run check && npm test && npm audit --audit-level=high && npm run build` in GitHub Actions CI (plus Firebase emulator tests).
4. Note harmless `EBADENGINE` warnings from `@firebase/*` on Node 22.24; Netlify uses `NODE_VERSION = "22"`.
5. Complete one ₹1–₹2 FamApp test payment via `/pay/<token>` before switching `UPI_MODE=live` and `UPI_MERCHANT_VPA` to PNB.
