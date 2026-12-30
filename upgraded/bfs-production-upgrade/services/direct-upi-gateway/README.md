# Direct UPI Gateway

Reusable, self-hosted, direct-to-bank **multi-bank UPI payment verifier** with zero custodial wallets, zero aggregator APIs, zero third-party checkout portals, and signed outbound webhooks.

Built on **Node.js 22 + TypeScript + built-in `node:sqlite` (WAL)** (~60–120 MB RAM). Plug it into **Bharat Financial Services** today and reuse the exact same VPS instance for any other project later.

## Supported Banks & UPI Apps

- **Primary Production:** Punjab National Bank (`pnb`)
- **Testing:** FamApp / FamPay (`famapp`)
- **Plug-in Ready:** HDFC, ICICI, SBI, Axis, Kotak 811, Bank of Baroda, Canara Bank, Union Bank of India, Federal Bank, IndusInd Bank, IDFC FIRST Bank, Yes Bank, Indian Bank, Paytm Payments Bank, PhonePe, Google Pay, CRED
- **Safety Net:** Strict generic Indian bank credit parser (never auto-matches unless the sender is explicitly allowlisted)

Every non-credit alert (debits, outgoing transfers, OTPs, failed payments, reversals, bill reminders, cashback promos) is rejected before matching. Amounts are parsed in exact integer paise, and global UTR + message hash deduplication prevents double-crediting across email and SMS/push channels.

## Quick Setup (New GitHub Repo)

1. Create an empty GitHub repository (for example, `direct-upi-gateway`).
2. Copy this folder into that repository and push:
   ```bash
   git init
   git add .
   git commit -m "Initial direct-upi-gateway release"
   git branch -M main
   git remote add origin https://github.com/<your-username>/direct-upi-gateway.git
   git push -u origin main
   ```
3. Run tests locally:
   ```bash
   npm install
   npm test
   npm run build
   ```

## Clean Cutover on EC2 VPS (Replacing CouPI-PG)

```bash
# 1. Stop & remove legacy CouPI-PG
sudo systemctl stop coupi-pg || true
sudo systemctl disable coupi-pg || true
sudo rm -f /etc/systemd/system/coupi-pg.service
rm -rf ~/gateways/coupi-pg

# 2. Clone and build this standalone gateway
cd ~
git clone https://github.com/<your-username>/direct-upi-gateway.git
cd direct-upi-gateway
npm install
npm run build
mkdir -p data
cp .env.example .env
nano .env   # Fill VPA, Gmail App Password, DEFAULT_APP_API_KEY, DEFAULT_APP_WEBHOOK_SECRET, webhook URL
chmod 600 .env

# 3. Install systemd service
sudo cp deploy/direct-upi-gateway.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now direct-upi-gateway
sudo systemctl status direct-upi-gateway

# 4. Repoint Nginx HTTPS (pay-api.bharatfinance.capital -> 127.0.0.1:8787)
sudo cp deploy/nginx-pay-api.conf /etc/nginx/sites-available/pay-api.bharatfinance.capital
sudo nginx -t && sudo systemctl reload nginx
```

## Switching FamApp Test → PNB Savings Production

Edit just 3 lines in `.env` on your VPS and restart:

```env
UPI_MODE=live
MERCHANT_UPI_VPA=your-pnb-upi@pnb
MERCHANT_PAYEE_NAME=Bharat Financial Services
BANK_FILTER_MODE=all   # or "pnb" to accept only PNB alerts
```

```bash
sudo systemctl restart direct-upi-gateway
```

## Optional Channel B: Android SMS / Notification Relay

If your bank delays or skips email alerts for small ₹1–₹50 test amounts, point any lightweight Android relay app (such as `NotifyUPI` or `notification-relay-webhook`) at:

`POST https://pay-api.bharatfinance.capital/v1/ingest/alert`

Headers:
- `X-Device-Id: <RELAY_DEVICE_ID>`
- `X-Timestamp: <unix_ms>`
- `X-Signature: <HMAC-SHA256 hex of "${timestamp}.${rawBody}" with RELAY_DEVICE_SECRET>`

Body:
```json
{ "channel": "sms", "sender": "AD-PNBSMS", "body": "Ac X1234 credited with Rs.499.01 on 29-12-26 ... Ref 636512345678" }
```

## API Contract (For Any Connected App)

Authenticate with `X-App-Id`, `X-Api-Key`, `X-Timestamp`, and `X-Signature` (HMAC-SHA256 of `${timestamp}.${rawBody}` using the app's webhook secret):

- `POST /v1/orders` — create collision-free order (returns `gatewayOrderId`, `payableAmountPaise`, `upiUri`, `expiresAtMs`)
- `GET /v1/orders/:id` — inspect order status
- `POST /v1/orders/:id/cancel` — cancel unpaid order and free its paise slot
- `GET /v1/credits/unmatched` — list incoming unmatched credits
- `POST /v1/credits/:eventId/match` — manually link unmatched credit to an order
- `POST /v1/credits/:eventId/dismiss` — dismiss unrelated credit
- `GET /v1/health` — listener status, active slot count, and webhook outbox depth

Outbound webhooks (`order.paid`, `order.expired`, `order.cancelled`, `credit.unmatched`) include `X-Gateway-Delivery-Id`, `X-Gateway-Timestamp`, `X-Gateway-Event`, and `X-Gateway-Signature-V2` (HMAC-SHA256 of `${timestamp}.${rawBody}`).
