# BFS Alert Relay (Android Companion App)

Lightweight native Android app that forwards incoming **bank/UPI credit SMS and push notifications** to your Direct UPI Gateway in **~1–3 seconds**.

- **Zero impact on the main website** — standalone project in `services/bfs-alert-relay/`.
- **Private by design** — rejects personal numbers, OTPs, and debits on the phone before sending anything.
- **Encrypted secret storage** — Device Secret is stored with Android KeyStore AES-256-GCM.
- **Offline-safe queue** — brief data drops are queued in SQLite and automatically retried via WorkManager.
- **Exact gateway contract** — signs every request with `X-Device-Id`, `X-Timestamp`, and `X-Signature` (`HMAC-SHA256("${timestamp}.${rawBody}")`) to `POST /v1/ingest/alert`.

## 1. Build the Installable `.apk` (No Android Studio Needed)

1. Push the contents of `services/bfs-alert-relay/` into a **new private GitHub repo** (for example, `bfs-alert-relay`).
2. Open the repo on GitHub → **Actions** tab → **Build BFS Alert Relay APK**.
3. Wait ~2 minutes for it to turn green → open the finished run → download **`bfs-alert-relay-apk`**.
4. Unzip and tap **`bfs-alert-relay-v1.0.0.apk`** on the merchant Android phone to install (allow "Install unknown apps" for your browser/files app).

*(Or open this folder in Android Studio and click **Build → Build APK(s)**.)*

## 2. Phone Setup (Once)

Open **BFS Alert Relay** on the phone receiving payments:
1. Tap **Allow** next to **SMS access**.
2. Tap **Open** next to **Notification access** → enable **BFS Payment Alert Listener**.
3. Tap **Fix** next to **Battery unrestricted** → allow (prevents Android/MIUI/ColorOS from killing the listener in the background).

## 3. Connect to Your Gateway (When Ready)

On your EC2 gateway (`~/direct-upi-gateway/.env`), set:
```env
RELAY_DEVICE_ID=bfs-phone-01
RELAY_DEVICE_SECRET=<generate a long random 32+ char string>
```
Then restart the gateway:
```bash
sudo systemctl restart direct-upi-gateway
```

Back in the **BFS Alert Relay** app:
- **Gateway HTTPS URL**: `https://pay-api.bharatfinance.capital`
- **Device ID**: `bfs-phone-01`
- **Device Secret**: the exact secret above
- **Receiving UPI ID** *(optional, recommended)*: your active merchant VPA
- Tap **Save settings** → **Test link** → you should see **Connected & HMAC signature verified (HTTP 200)**.

*(Note: subtle app credit is tucked inside the bottom version footer — tap `v1.0.0 · Bharat Financial Services` 5 times.)*
