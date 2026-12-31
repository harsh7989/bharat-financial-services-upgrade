import 'dotenv/config';
import { GatewayStore } from './db.js';
import { ImapAlertListener } from './imap.js';
import { createGatewayServer } from './server.js';
import { WebhookDispatcher } from './webhooks.js';

const mode = process.env.UPI_MODE === 'live' ? 'live' : 'test';
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 8787);
const sqlitePath = process.env.SQLITE_PATH || './data/gateway.sqlite';
const bankFilterMode = (process.env.BANK_FILTER_MODE || 'all').trim();
const extraTrustedSenders = String(process.env.TRUSTED_SENDER_ALLOWLIST || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

const store = new GatewayStore({
  sqlitePath,
  mode,
  defaultMerchantVpa: (process.env.MERCHANT_UPI_VPA || '').trim(),
  defaultMerchantPayeeName: (process.env.MERCHANT_PAYEE_NAME || 'Merchant').trim(),
  bankFilterMode,
  maxPaiseOffset: Number(process.env.MAX_PAISE_OFFSET || 99),
  defaultOrderTtlSeconds: Number(process.env.DEFAULT_ORDER_TTL_SECONDS || 900),
  webhookMaxAttempts: Number(process.env.WEBHOOK_MAX_ATTEMPTS || 8),
});

// Seed default client application from env (more apps can be added anytime in SQLite).
const defaultAppId = (process.env.DEFAULT_APP_ID || 'default').trim();
const defaultApiKey = (process.env.DEFAULT_APP_API_KEY || '').trim();
const defaultWebhookUrl = (process.env.DEFAULT_APP_WEBHOOK_URL || '').trim();
const defaultWebhookSecret = (process.env.DEFAULT_APP_WEBHOOK_SECRET || '').trim();
if (defaultApiKey && defaultWebhookSecret) {
  store.upsertApp({
    appId: defaultAppId,
    name: (process.env.DEFAULT_APP_NAME || defaultAppId).trim(),
    apiKey: defaultApiKey,
    webhookUrl: defaultWebhookUrl,
    webhookSecret: defaultWebhookSecret,
    merchantVpa: (process.env.MERCHANT_UPI_VPA || '').trim(),
    merchantPayeeName: (process.env.MERCHANT_PAYEE_NAME || defaultAppId).trim(),
    bankFilterMode,
  });
}

// Optional Android SMS / Notification Relay device registration
const relayDeviceId = (process.env.RELAY_DEVICE_ID || '').trim();
const relayDeviceSecret = (process.env.RELAY_DEVICE_SECRET || '').trim();
if (relayDeviceId && relayDeviceSecret) {
  store.upsertRelayDevice(relayDeviceId, relayDeviceSecret, 'Primary Android Relay');
}

const imap = new ImapAlertListener(store, {
  enabled: String(process.env.IMAP_ENABLED || 'false').toLowerCase() === 'true',
  host: process.env.IMAP_HOST || 'imap.gmail.com',
  port: Number(process.env.IMAP_PORT || 993),
  user: (process.env.IMAP_USER || '').trim(),
  pass: (process.env.IMAP_PASS || '').replace(/\s+/g, ''),
  mailbox: process.env.IMAP_MAILBOX || 'INBOX',
  pollIntervalSeconds: Number(process.env.IMAP_POLL_INTERVAL_SECONDS || 5),
  bankFilterMode,
  extraTrustedSenders,
  onWebhookQueued: () => void dispatcher.flushOnce(),
});

const dispatcher = new WebhookDispatcher(store, {
  timeoutMs: Number(process.env.WEBHOOK_TIMEOUT_MS || 10_000),
  allowInsecureUrls: String(process.env.ALLOW_INSECURE_WEBHOOK_URLS || 'false').toLowerCase() === 'true',
  pollIntervalMs: 1000,
});

const server = createGatewayServer({
  store,
  getImapStatus: () => imap.getStatus(),
  bankFilterMode,
  extraTrustedSenders,
  onWebhookQueued: () => void dispatcher.flushOnce(),
});

const expiryTimer = setInterval(() => {
  const expired = store.expireStaleOrders();
  if (expired > 0) void dispatcher.flushOnce();
}, 15_000);
expiryTimer.unref?.();

server.listen(port, host, async () => {
  console.log(`[direct-upi-gateway] listening on http://${host}:${port} (mode=${mode}, banks=${bankFilterMode})`);
  dispatcher.start();
  await imap.start();
});

async function shutdown() {
  clearInterval(expiryTimer);
  dispatcher.stop();
  await imap.stop();
  server.close(() => {
    store.close();
    process.exit(0);
  });
}

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
