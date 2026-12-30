# Netlify Environment Variables — Bharat Financial Services

Configure these variables in **Netlify → Site configuration → Environment variables**.
Never commit real values, `.env`, `.env.local`, or service-account JSON files to Git.
Server-only secrets must **never** be prefixed with `VITE_`.

---

## 1. Mandatory (Live Auth, Database & Security)

| Variable | Prefix / Scope | Purpose |
| --- | --- | --- |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | Server-only | Full Firebase Admin SDK service-account JSON (single line). Without this, production API routes fail closed with HTTP `503`. |
| `PRIMARY_ADMIN_EMAIL` | Server-only | Verified email allowed to perform initial System Owner bootstrap. |
| `APP_ORIGINS` | Server-only | Comma-separated allowed origins (e.g. `https://bharatfinance.capital,https://www.bharatfinance.capital,https://bharatfinservadmin.netlify.app`). |
| `APP_PUBLIC_URL` | Server-only | Canonical public site URL (`https://bharatfinance.capital`). Used to build `/pay/<token>` customer links and email links. |
| `VITE_FIREBASE_API_KEY` | Public (Browser) | Firebase Web App API key. |
| `VITE_FIREBASE_AUTH_DOMAIN` | Public (Browser) | Firebase Auth domain (`<project>.firebaseapp.com`). |
| `VITE_FIREBASE_PROJECT_ID` | Public (Browser) | Firebase project ID. |
| `VITE_FIREBASE_STORAGE_BUCKET` | Public (Browser) | Firebase storage bucket. |
| `VITE_FIREBASE_MESSAGING_SENDER_ID` | Public (Browser) | Firebase messaging sender ID. |
| `VITE_FIREBASE_APP_ID` | Public (Browser) | Firebase web app ID. |

---

## 2. Direct-to-Bank UPI Gateway (Replaces Cashfree & YouPI-PG)

Points to your standalone `direct-upi-gateway` service running on your EC2 VPS (`https://github.com/harsh7989/Nonance-upi`).
Do **not** set legacy `CASHFREE_*` or `YOUPI_*` variables — those integrations have been completely removed.

| Variable | Required | Purpose |
| --- | --- | --- |
| `UPI_MODE` | Required | `test` while testing on FamApp, `live` for PNB savings production. |
| `UPI_GATEWAY_URL` | Required | HTTPS origin of your VPS gateway (`https://pay-api.bharatfinance.capital`). |
| `UPI_APP_ID` | Required | Client app identifier registered on the gateway (e.g. `bfs`). |
| `UPI_API_KEY` | Required | Matches `DEFAULT_APP_API_KEY` in VPS `~/direct-upi-gateway/.env`. |
| `UPI_WEBHOOK_SECRET` | Required | Matches `DEFAULT_APP_WEBHOOK_SECRET` in VPS `~/direct-upi-gateway/.env`. Used for raw-body HMAC-SHA256 verification. |
| `UPI_MERCHANT_VPA` | Required | Receiving UPI ID (`your-fampay@fam` for test, `your-pnb@pnb` for live). |
| `UPI_MERCHANT_NAME` | Optional | Payee display name shown in UPI apps (`Bharat Financial Services`). |

---

## 3. Private Document Vault (Filebase / S3 / R2-compatible)

| Variable | Required | Purpose |
| --- | --- | --- |
| `R2_ACCOUNT_ID` | Optional | Storage account identifier (if applicable). |
| `R2_ACCESS_KEY_ID` | Required for uploads | Private bucket access key ID. |
| `R2_SECRET_ACCESS_KEY` | Required for uploads | Private bucket secret access key. |
| `R2_BUCKET_NAME` | Required for uploads | Private document bucket name. |
| `R2_ENDPOINT` | Required for uploads | S3-compatible endpoint (e.g. `https://s3.filebase.io`). |

---

## 4. Transactional Email, Backups & Public Branding (Optional)

| Variable | Required | Purpose |
| --- | --- | --- |
| `BREVO_API_KEY` | Optional | Enables Brevo transactional emails (receipts, invites, alerts). |
| `MAIL_FROM` | Optional | Verified sender email address. |
| `MAIL_FROM_NAME` | Optional | Sender display name (`Bharat Financial Services`). |
| `ADMIN_NOTIFICATION_EMAIL` | Optional | Admin inbox for internal payment/application alerts. |
| `BFS_BACKUP_EXPORT_TOKEN` | Optional | Bearer/header token for `backup-export` Netlify function. |
| `VITE_PUBLIC_LEGAL_NAME` | Optional | Public business name override. |
| `VITE_PUBLIC_SUPPORT_EMAIL` | Optional | Public contact email override. |
| `VITE_PUBLIC_SUPPORT_PHONE` | Optional | Public support phone override. |
| `VITE_PUBLIC_BUSINESS_ADDRESS` | Optional | Public registered office address override. |

---

## 5. Production Guard Flag (Do NOT Enable in Production)

- `BFS_ALLOW_PREVIEW_DEMO` — **Never set this on Netlify.** Production (`NETLIFY=true` or `NODE_ENV=production`) always runs strictly fail-closed with zero demo accounts and zero in-memory sample data.
