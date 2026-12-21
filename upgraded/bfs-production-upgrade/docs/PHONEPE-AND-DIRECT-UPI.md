# BFS PhonePe PG and direct UPI setup

This implementation adds two alternative payment paths without removing or changing existing Cashfree payment records.

## Providers

- **Cashfree:** existing integration. Set `CASHFREE_ENABLED=false` in Netlify while the Cashfree merchant account is restricted. Set it to `true` after Cashfree confirms activation and domain approval.
- **PhonePe PG v2:** hosted PhonePe checkout for applicant registration and System Owner-generated customer lead links. It is available only when all PhonePe client and webhook credentials are present. PhonePe confirms payment through its server-to-server status API; a redirect is not proof. Customer lead payments return to the public BFS `/payment-result?order_id=...` page, which checks the order against PhonePe.
- **Direct UPI:** BFS-hosted `/pay-upi?order=...` link creates a fixed-amount UPI intent. The customer can open a UPI app and submit a UTR. This stays `PENDING_REVIEW` until the System Owner matches the amount and UTR against the actual receiving bank account.

## Netlify server-only environment variables

| Variable | Purpose |
|---|---|
| `CASHFREE_ENABLED` | `false` while Cashfree is unavailable; `true` when re-enabled |
| `PHONEPE_ENV` | `sandbox` for testing, then `production` after activation |
| `PHONEPE_CLIENT_ID` | PhonePe PG v2 merchant client ID |
| `PHONEPE_CLIENT_SECRET` | PhonePe PG v2 merchant client secret |
| `PHONEPE_CLIENT_VERSION` | Version supplied by PhonePe |
| `PHONEPE_WEBHOOK_USERNAME` | Callback username configured in PhonePe |
| `PHONEPE_WEBHOOK_PASSWORD` | Callback password configured in PhonePe |
| `BFS_UPI_VPA` | BFS business/merchant UPI ID |
| `BFS_UPI_NAME` | Payee display name registered with the receiving bank |
| `BFS_PUBLIC_ORIGIN` | Canonical public origin for payment links and redirects, e.g. `https://bharatfinance.capital` |

Never add these credentials to Vite variables, source code, GitHub files, browser storage or customer-facing payloads. Configure them in Netlify's server environment and redeploy.

## PhonePe dashboard setup

1. Register Bharat Financial Services as a merchant with PhonePe PG and complete the requested business KYC and website review.
2. Obtain the **PG v2 Standard Checkout** sandbox credentials first.
3. Configure a server-to-server webhook URL:
   `https://bharatfinance.capital/.netlify/functions/phonepe-webhook`
4. Set the exact same webhook username and password in PhonePe and the Netlify variables above.
5. Test with PhonePe sandbox credentials and verify successful, failed, pending, replayed and delayed callbacks.
6. Only after merchant activation and sandbox testing, switch `PHONEPE_ENV=production` and replace sandbox credentials with the production credentials issued by PhonePe.

The webhook verifies PhonePe's SHA-256 callback authorization and then re-fetches the order from PhonePe. The app marks the application paid only when the provider status is `COMPLETED` and the integer-paise amount exactly matches the BFS payment record.

## Direct UPI setup

1. Use the BFS business/merchant VPA associated with the account that is authorised to receive the particular BFS fee.
2. Set `BFS_UPI_VPA` and `BFS_UPI_NAME` in Netlify.
3. Redeploy the Netlify site.
4. Admins can create a fixed-amount payment link from Payment Management for a lead or an agent application. The System Owner can also create a hosted PhonePe PG link for a customer lead from Payment Management; customers return to the BFS payment result page, which verifies against PhonePe's server-side status API.
5. The customer opens the hosted HTTPS link, pays the exact amount through a UPI app, and submits the UTR.
6. The System Owner must compare the UTR, amount and receiving bank account credit before choosing **Confirm bank credit** in Payment Management.

A QR/UPI intent, UTR, screenshot, customer assertion or browser redirect is not authoritative confirmation. Underpaid, overpaid, duplicate or mismatched payments must remain unresolved until manually reconciled. Do not accept third-party collections or route funds on behalf of unrelated businesses through this fallback. Confirm the correct merchant/acquirer arrangement and applicable legal obligations with the bank.

## Deployment and acceptance checklist

- [ ] Keep Cashfree disabled while its account restriction remains active.
- [ ] Set only PhonePe sandbox credentials and sandbox callback credentials in Netlify.
- [ ] Set the BFS merchant VPA and payee name in Netlify.
- [ ] Deploy a Netlify preview and create an applicant sandbox checkout.
- [ ] Confirm PhonePe redirects to its hosted checkout, then verify the order through the status endpoint.
- [ ] Create a direct UPI test link and confirm the hosted `/pay-upi` page opens on Android.
- [ ] Submit a UTR and confirm the record remains `PENDING_REVIEW`.
- [ ] Confirm that the System Owner can mark it paid only with a matching amount, UTR and explicit bank-credit confirmation.
- [ ] Verify duplicate UTRs, duplicate payment attempts, expiry and rejected references.
- [ ] Test the public site, policy routes, login routes and Cashfree regression tests.
- [ ] Enable production credentials only after PhonePe activates the merchant account and production checks pass.

No live payment provider has been enabled by this code change. Netlify credentials, merchant onboarding and bank-side configuration remain operator-controlled.
