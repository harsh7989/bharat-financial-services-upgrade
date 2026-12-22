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

