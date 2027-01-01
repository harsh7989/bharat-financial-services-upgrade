import { GatewayStore } from './db.js';
import { signTimestampedPayload, validateWebhookUrl } from './security.js';

export interface WebhookDispatcherConfig {
  timeoutMs: number;
  allowInsecureUrls: boolean;
  pollIntervalMs?: number;
}

export class WebhookDispatcher {
  private readonly store: GatewayStore;
  private readonly cfg: WebhookDispatcherConfig;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(store: GatewayStore, cfg: WebhookDispatcherConfig) {
    this.store = store;
    this.cfg = cfg;
  }

  start() {
    if (this.timer) return;
    const ms = Math.max(1000, this.cfg.pollIntervalMs ?? 3000);
    this.timer = setInterval(() => {
      void this.flushOnce();
    }, ms);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async flushOnce() {
    if (this.busy) return;
    this.busy = true;
    try {
      const due = this.store.getDueWebhooks(Date.now(), 20);
      for (const item of due) {
        const app = this.store.getApp(item.appId);
        if (!app || !app.active || !app.webhookUrl) {
          this.store.markWebhookRetry(item.deliveryId, item.attempts, null, 'App webhook URL not configured.');
          continue;
        }
        let targetUrl = '';
        try {
          targetUrl = validateWebhookUrl(app.webhookUrl, this.cfg.allowInsecureUrls);
        } catch (err) {
          this.store.markWebhookRetry(
            item.deliveryId,
            item.attempts,
            null,
            err instanceof Error ? err.message : 'Invalid webhook URL.',
          );
          continue;
        }

        const timestamp = String(Date.now());
        const signature = signTimestampedPayload(app.webhookSecret, timestamp, item.payloadJson);
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), this.cfg.timeoutMs);
        try {
          const res = await fetch(targetUrl, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-gateway-app-id': app.appId,
              'x-gateway-event': item.eventType,
              'x-gateway-delivery-id': item.deliveryId,
              'x-gateway-timestamp': timestamp,
              'x-gateway-signature-v2': signature,
            },
            body: item.payloadJson,
            signal: controller.signal,
          });
          if (res.ok) {
            this.store.markWebhookDelivered(item.deliveryId, res.status);
          } else {
            this.store.markWebhookRetry(item.deliveryId, item.attempts, res.status, `HTTP ${res.status}`);
          }
        } catch (err) {
          this.store.markWebhookRetry(
            item.deliveryId,
            item.attempts,
            null,
            err instanceof Error ? err.message : 'Delivery network failure',
          );
        } finally {
          clearTimeout(timeout);
        }
      }
    } finally {
      this.busy = false;
    }
  }
}
