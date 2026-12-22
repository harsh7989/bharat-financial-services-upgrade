# BFS Cashfree + self-hosted YouPI PG setup

This release exposes exactly two current online payment methods in BFS:

1. **Cashfree** — the existing integration and Cashfree dashboard payment-link attachment flow. Keep it disabled while the merchant account is restricted.
2. **YouPI PG** — a separately hosted self-hosted UPI gateway. BFS calls its merchant REST API from Netlify Functions, redirects the customer to YouPI's hosted checkout, and processes signed YouPI webhooks.

The earlier PhonePe PG and manual UPI QR/UTR implementation has been removed from the active BFS application. Historic payment records are retained for audit/history only.

## Architecture

- BFS frontend never receives the YouPI merchant API key or webhook secret.
- `youpi-create-order` creates an order for an authenticated applicant registration.
- `admin-create-youpi-link` creates a hosted YouPI checkout for a selected customer lead or agent application.
- BFS stores its own order ID, the YouPI payment ID, the exact INR amount in paise, the provider environment and the target record in Firestore.
- BFS sends a server-to-server `POST /api/v1/payments` request to YouPI with `X-Merchant-Id`, `X-Merchant-Key` and an idempotency key. The returned hosted `checkoutUrl` is validated against `YOUPI_CHECKOUT_ORIGIN` and is the link shared with the customer.
- YouPI calls the BFS webhook at `/.netlify/functions/youpi-webhook`. BFS verifies HMAC-SHA256 on the raw request body, timestamp, delivery ID and event header, then processes the event idempotently.
- A UPI alert is **not** final settlement. `OBSERVED_SUCCESS` remains pending; `MANUAL_REVIEW` remains held. Only `RECONCILED` with method `UPI`, settlement state `RECONCILED`, matching BFS order ID, YouPI payment ID and exact amount in paise marks the BFS payment paid.
- The customer is redirected to `/payment-result?provider=youpi&order_id=...` or returned to the applicant workspace. The return page/status check is informational; it does not override the signed webhook/reconciliation rules.

## Netlify environment variables

Add all of these as **server-only** variables in Netlify. Never prefix them with `VITE_`.

| Variable | Value / purpose |
|---|---|
| `CASHFREE_ENABLED` | `false` while Cashfree is restricted; `true` only after reactivation |
| `YOUPI_ENABLED` | `false` until the gateway, merchant, webhook and persistence are configured; then `true` |
| `YOUPI_ENV` | `sandbox` for test, `production` for live |
| `YOUPI_API_URL` | HTTPS origin of YouPI Payment Core API, e.g. `https://api-pay.example.com` |
| `YOUPI_CHECKOUT_ORIGIN` | HTTPS origin serving YouPI hosted checkout, e.g. `https://pay.example.com` |
| `YOUPI_MERCHANT_ID` | Merchant UUID from YouPI Merchant Admin |
| `YOUPI_MERCHANT_API_KEY` | Merchant API key used for `X-Merchant-Key` |
| `YOUPI_WEBHOOK_SECRET` | The merchant webhook HMAC secret used by YouPI to sign events |
| `BFS_PUBLIC_ORIGIN` | `https://bharatfinance.capital` |

`YOUPI_API_URL` and `YOUPI_CHECKOUT_ORIGIN` may use the same origin if the reverse proxy routes both services on one host. They can also be separate subdomains. Use exactly the origins configured in the YouPI deployment.

**Environment-label note:** `YOUPI_ENV` is a BFS-side label used to segregate/report payment records as `sandbox` or `production`; this adapter does not change YouPI's API hostname or create a provider sandbox. Use a separate YouPI test deployment/merchant when testing. Do not set `YOUPI_ENV=sandbox` and assume that real customer funds are protected from live processing.


## Recommended YouPI hostnames for bharatfinance.capital

The YouPI production launcher derives hostnames from `CLOUDFLARE_DOMAIN` and `DEPLOYMENT_PREFIX`. For this installation, use:

| YouPI service | Hostname | Local service |
|---|---|---|
| Hosted checkout | `pay.bharatfinance.capital` | port `7000` |
| Payment Core API | `pay-api.bharatfinance.capital` | port `6100` |
| Merchant Admin | `pay-admin.bharatfinance.capital` | port `6001` |
| Gmail observer (only if enabled) | `pay-gmail.bharatfinance.capital` | port `6003` |
| Demo store | `pay-store.bharatfinance.capital` | port `5000` |

These are subdomains of the existing domain. **Do not point `bharatfinance.capital` or `www.bharatfinance.capital` at YouPI.** The main BFS homepage and policy pages must continue to be served by the BFS Netlify site.

Use these BFS Netlify values once YouPI is running:
- `YOUPI_API_URL=https://pay-api.bharatfinance.capital`
- `YOUPI_CHECKOUT_ORIGIN=https://pay.bharatfinance.capital`
- `BFS_PUBLIC_ORIGIN=https://bharatfinance.capital`

## YouPI production host setup (VPS / Docker Compose)

The YouPI repository contains a multi-service Docker Compose setup. For a durable deployment:

1. Provision a Linux VPS with enough memory/CPU for the API, checkout, merchant admin and whichever observer services you choose to run. Use Node/Docker versions supported by the repository.
2. Clone the official `youpi-pg/YouPI-PG` repository on the VPS and pin the exact tested commit/tag. Do not deploy an unpinned moving branch for production.
3. Configure the repository's `.env` on the VPS (never commit it):
   - `NODE_ENV=production`
   - `YOUPI_MODE=production`
   - `YOUPI_ALLOW_LOCALHOST_MODE=false`
   - `CLOUDFLARE_DOMAIN=bharatfinance.capital`
   - `DEPLOYMENT_PREFIX=pay`
   - `CHECKOUT_PUBLIC_URL=https://pay.bharatfinance.capital`
   - `BASE_PAYMENT_API_URL=http://127.0.0.1:6100` (internal service-to-service URL; keep port 6100 on loopback)
   - `BASE_CHECKOUT_URL=https://pay.bharatfinance.capital`
   - `BASE_ADMIN_URL=https://pay-admin.bharatfinance.capital`
   - `YOUPI_ALLOWED_ORIGINS=https://bharatfinance.capital,https://www.bharatfinance.capital`
   - `YOUPI_ALLOWED_RETURN_ORIGINS=https://bharatfinance.capital,https://www.bharatfinance.capital`
   - `USE_SQLITE_FALLBACK=true` and `SQLITE_DB_PATH=/app/data/youpi_pg.sqlite` only when using the persistent Compose volume; otherwise configure a durable PostgreSQL `DATABASE_URL` and set the SQLite fallback off.
   - Set `WEBHOOK_MAX_RETRIES=5` or higher per the operating runbook.
   - Generate and set unique `ENCRYPTION_MASTER_KEY` (64 hex characters), `JWT_SECRET` and `ADMIN_API_TOKEN`. Keep them in the VPS secret manager or protected environment file with owner-only permissions.
   - Configure the database. If using SQLite, set `USE_SQLITE_FALLBACK=true`, `SQLITE_DB_PATH=/app/data/youpi_pg.sqlite` and retain the Compose named volume `youpi-data`. Make regular encrypted backups and test restores. Do not use Render's sample/demo service as the live gateway; its current start script is only a health-check placeholder and responds 503 for application traffic.
4. Before exposing the VPS, review the Compose port bindings. The repository's default Compose file publishes the API and checkout ports on all host interfaces. For a Cloudflare Tunnel deployment, bind the host ports to loopback (for example `127.0.0.1:6100:6100` and `127.0.0.1:7000:7000`), and likewise keep merchant admin/control/observer services loopback-only. Block direct public inbound access to these service ports at the VPS firewall.
5. Run the gateway with `docker compose up -d --build`. Confirm the API health endpoint locally at `http://127.0.0.1:6100/health` and the checkout portal locally at `http://127.0.0.1:7000`.
6. Configure a Cloudflare Tunnel (or a hardened reverse proxy) to route:
   - `pay.bharatfinance.capital` → `http://127.0.0.1:7000`
   - `pay-api.bharatfinance.capital` → `http://127.0.0.1:6100`
   - `pay-admin.bharatfinance.capital` → `http://127.0.0.1:6001`
   Protect `pay-admin` with Cloudflare Access or another strong access restriction. Do not expose control center, Gmail/SMS observer administration or admin API tokens to the public internet. YouPI can also manage a Cloudflare Tunnel command through its own settings; use one tunnel-management method, not two conflicting ones.
7. Open `https://pay-admin.bharatfinance.capital` through the restricted admin access and finish the YouPI first-run setup. Configure the BFS merchant, business name/support details, approved receiving UPI account and merchant API credentials. Keep the gateway's receiving-account and observer features intact; this BFS change integrates with its merchant API and does not remove those gateway modules.
8. Verify that the checkout URL returned by a test API call starts with `https://pay.bharatfinance.capital/` and that the API is reachable at `https://pay-api.bharatfinance.capital`.
9. Only after the VPS, database persistence, HTTPS routes, receiving-account observer and statement-import flow have passed their own tests should you enable YouPI in the BFS Netlify Deploy Preview environment.

The YouPI sample `render.yaml` is explicitly a demo health endpoint, not a full payment gateway deployment. The repository's Vercel service configuration is marked beta and its own deployment notes warn that long-running observers and SQLite need a persistent database/worker strategy. Use a persistent VPS/Compose deployment or another fully persistent host that runs all required services and workers.

## YouPI server-side configuration

YouPI is a separate long-running application; do not try to run its database, queue, payment API, checkout, admin panel or observers inside Netlify Functions.

1. Deploy the YouPI repository on a persistent Linux host or a supported persistent multi-service platform. Follow that repository's deployment guide and use a persistent production database/volume with backups. Do not use an ephemeral filesystem for SQLite payment data.
2. Use the Node version required by the checked-out YouPI package manifest (the repository's current package declares Node `>=24.22.1`).
3. Configure the YouPI environment secrets in the host's secret manager, not in Git.
4. Configure the public Payment API and Checkout URLs and TLS/reverse-proxy routing. Keep the admin panel and observer/control services restricted; do not expose admin tokens or observer endpoints publicly.
5. Set the YouPI allowed return origin to `https://bharatfinance.capital` (for example `YOUPI_ALLOWED_RETURN_ORIGINS=https://bharatfinance.capital`). Configure the checkout frame/CORS origin only if using an embedded checkout; BFS uses a top-level hosted redirect.
6. Create or select the BFS merchant in YouPI Merchant Admin. Configure its business identity and the receiving account. Copy the exact merchant UUID, API key and webhook secret separately.
7. Set the merchant webhook URL to:
   `https://bharatfinance.capital/.netlify/functions/youpi-webhook`
8. Ensure the YouPI merchant API can reach BFS over HTTPS and YouPI's webhook engine can retry failed deliveries. Do not place the merchant API key or webhook secret in browser code.
9. Configure and test YouPI's receiving-account observer workflow according to its own deployment documentation. Confirm the receiving account belongs to the business authorised to collect the BFS fee.
10. Configure bank-statement reconciliation in YouPI. Its merchant contract distinguishes an observed alert from statement-reconciled funds; do not tell BFS users that an observed notification is already settled.

## Payment-link generation

### Applicant registration

1. The applicant completes the BFS application.
2. BFS shows Cashfree and/or YouPI based on server-side readiness.
3. When the applicant chooses YouPI, BFS creates a unique `bfsyp_...` order and binds the exact application fee and applicant UID.
4. BFS calls YouPI's `POST /api/v1/payments` and stores the returned payment ID and hosted checkout URL.
5. The browser is redirected to the YouPI checkout.
6. YouPI sends its signed lifecycle events to BFS. The applicant can see the status in the BFS portal.

### Customer lead

1. An admin opens **Payment Management**.
2. Selects **Create a YouPI PG payment link**.
3. Chooses a customer lead, pastes its BFS Lead ID and enters the exact amount.
4. BFS creates a unique payment order bound to that lead and amount, obtains the hosted YouPI checkout URL and displays a Copy Link action.
5. The admin shares that one-time checkout URL with the customer (for example, using WhatsApp).
6. YouPI's signed webhook updates the matching payment record. The payment is shown as paid only after a matching `RECONCILED` event.

### Agent application

In Payment Management, choose **Agent Application** and paste the application ID. BFS reads the registration fee from Firestore; the admin cannot override the amount.

The link is not a reusable generic amount link. Each generated checkout has its own BFS order ID, target record, amount and YouPI payment ID.

## Webhook

Configure exactly:

`https://bharatfinance.capital/.netlify/functions/youpi-webhook`

The implementation expects the YouPI headers:

- `X-Gateway-Signature`
- `X-Gateway-Signature-V2` (when timestamp signing is used)
- `X-Gateway-Timestamp`
- `X-Gateway-Delivery-Id`
- `X-Gateway-Event`

The HMAC key is `YOUPI_WEBHOOK_SECRET`. BFS verifies the raw body and delivery metadata before applying an event. Test both first delivery and retries/duplicate delivery IDs.

## Test and release checklist

- [ ] Deploy YouPI on persistent infrastructure with HTTPS and a backed-up database.
- [ ] Confirm YouPI Merchant Admin, receiving-account setup and observers are working.
- [ ] Configure the BFS merchant UUID, API key and separate webhook secret.
- [ ] Set the YouPI merchant webhook URL to the BFS endpoint.
- [ ] Allowlist `https://bharatfinance.capital` as a return origin on YouPI.
- [ ] Add the YouPI variables in Netlify Deploy Preview scope; keep `YOUPI_ENABLED=false` until all values are present.
- [ ] Set `YOUPI_ENV=sandbox` and enable YouPI in the preview after test credentials are ready.
- [ ] Test applicant registration checkout and System Owner-created lead payment links.
- [ ] Test pending, queued, failed, expired, cancelled, observed-success, manual-review and reconciled events.
- [ ] Confirm that `OBSERVED_SUCCESS`, ordinary `SUCCESS`, UTR text and browser redirects never mark a UPI application paid.
- [ ] Test wrong amount, wrong order ID, wrong payment ID, invalid HMAC, stale timestamp, duplicate delivery and late reconciliation.
- [ ] Import a synthetic/test bank statement in YouPI and confirm only a matching `RECONCILED` event marks BFS as paid.
- [ ] Confirm Cashfree regression tests and existing Cashfree dashboard-link attachment still work.
- [ ] After acceptance, use YouPI production credentials, set `YOUPI_ENV=production`, enable `YOUPI_ENABLED=true`, and redeploy.
- [ ] Keep `CASHFREE_ENABLED=false` until Cashfree restores the merchant methods and approves the current BFS domain.

## Important operational notes

- YouPI is not a bank, NPCI switch or acquiring bank. The self-hosted service is software that observes and reconciles UPI credit evidence against the configured receiving account.
- An observer alert is not a bank settlement. BFS must wait for YouPI's `RECONCILED` webhook before setting its application/lead payment as received.
- Use the merchant account and receiving bank account authorised for the business and fee being collected.
- Historical PhonePe/manual-UPI payment records are retained for audit but those providers are not exposed as active options.

## YouPI source and deployment rights

BFS integrates with the YouPI merchant REST API; it does not copy or bundle the YouPI gateway source code into the BFS application. The current YouPI repository root package declares a **Commercial** license. Confirm that the business has permission/a licence to deploy and operate that repository before hosting it for commercial BFS collections. A tested deployment does not change the repository's stated licensing terms.

