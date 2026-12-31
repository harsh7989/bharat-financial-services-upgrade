import http from 'node:http';
import { GatewayStore } from './db.js';
import { parseCreditAlert } from './parsers/index.js';
import { hashApiKey, safeEqual, verifyTimestampedSignature } from './security.js';
import type { AlertChannel, AppRecord } from './types.js';

export interface HttpServerOptions {
  store: GatewayStore;
  getImapStatus: () => { enabled: boolean; connected: boolean; lastSyncAtMs: number | null };
  bankFilterMode: string;
  extraTrustedSenders: string[];
  onWebhookQueued?: () => void;
}

const MAX_BODY_BYTES = 128 * 1024;
const rateBuckets = new Map<string, { count: number; resetAtMs: number }>();

function checkRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  if (rateBuckets.size > 5000) {
    for (const [bucketKey, bucket] of rateBuckets) {
      if (bucket.resetAtMs <= now) rateBuckets.delete(bucketKey);
    }
  }
  const entry = rateBuckets.get(key);
  if (!entry || entry.resetAtMs <= now) {
    rateBuckets.set(key, { count: 1, resetAtMs: now + windowMs });
    return true;
  }
  if (entry.count >= maxRequests) return false;
  entry.count += 1;
  return true;
}

function isLoopbackAddress(addr: string): boolean {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function resolveClientIp(req: http.IncomingMessage): string {
  const socketIp = String(req.socket.remoteAddress || 'unknown').trim();
  if (isLoopbackAddress(socketIp)) {
    const realIp = headerStr(req, 'x-real-ip').trim();
    if (realIp) return realIp;
    const forwardedFor = headerStr(req, 'x-forwarded-for');
    if (forwardedFor) {
      const hops = forwardedFor.split(',').map(h => h.trim()).filter(Boolean);
      if (hops.length > 0) return hops[hops.length - 1];
    }
  }
  return socketIp;
}

function sendJson(res: http.ServerResponse, status: number, body: Record<string, unknown>) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  });
  res.end(payload);
}

async function readRawBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        req.destroy();
        reject(new Error('PAYLOAD_TOO_LARGE'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function headerStr(req: http.IncomingMessage, name: string): string {
  const val = req.headers[name.toLowerCase()];
  return Array.isArray(val) ? val[0] || '' : val || '';
}

function authenticateApp(store: GatewayStore, req: http.IncomingMessage, rawBody: string): { app: AppRecord } | { error: string; status: number } {
  const appId = headerStr(req, 'x-app-id');
  const apiKey = headerStr(req, 'x-api-key');
  const timestamp = headerStr(req, 'x-timestamp');
  const signature = headerStr(req, 'x-signature');

  if (!appId || !apiKey) {
    return { status: 401, error: 'Missing X-App-Id or X-Api-Key header.' };
  }
  const app = store.getApp(appId);
  if (!app || !app.active) {
    return { status: 401, error: 'Unknown or inactive application.' };
  }
  if (!safeEqual(app.apiKeyHash, hashApiKey(apiKey))) {
    return { status: 401, error: 'Invalid API key.' };
  }
  // When timestamp + signature are sent (recommended), enforce HMAC-SHA256 replay protection.
  if (signature || timestamp) {
    const valid = verifyTimestampedSignature({
      secret: app.webhookSecret,
      timestamp,
      rawBody,
      signature,
      maxSkewSeconds: 300,
    });
    if (!valid) {
      return { status: 401, error: 'Invalid or stale request signature.' };
    }
  }
  return { app };
}

export function createGatewayServer(options: HttpServerOptions): http.Server {
  const { store, getImapStatus, bankFilterMode, extraTrustedSenders, onWebhookQueued } = options;

  return http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const ip = resolveClientIp(req);

    try {
      // Public lightweight liveness probe (isolated per client IP so floods cannot starve /v1/*)
      if (method === 'GET' && pathname === '/healthz') {
        if (!checkRateLimit(`health:${ip}`, 120, 60_000)) {
          sendJson(res, 429, { error: 'Rate limit exceeded.' });
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      const rawBody = method === 'GET' || method === 'HEAD' ? '' : await readRawBody(req);

      // Channel B: Signed Android SMS / Notification Relay ingestion endpoint
      if (method === 'POST' && pathname === '/v1/ingest/alert') {
        const deviceId = headerStr(req, 'x-device-id');
        const timestamp = headerStr(req, 'x-timestamp');
        const signature = headerStr(req, 'x-signature');
        const device = deviceId ? store.getRelayDevice(deviceId) : null;
        if (!device || !device.active) {
          if (!checkRateLimit(`relay-auth-fail:${ip}`, 60, 60_000)) {
            sendJson(res, 429, { error: 'Rate limit exceeded.' });
            return;
          }
          sendJson(res, 401, { error: 'Unauthorized relay device.' });
          return;
        }
        const ok = verifyTimestampedSignature({
          secret: device.secret,
          timestamp,
          rawBody,
          signature,
          maxSkewSeconds: 300,
        });
        if (!ok) {
          if (!checkRateLimit(`relay-auth-fail:${ip}`, 60, 60_000)) {
            sendJson(res, 429, { error: 'Rate limit exceeded.' });
            return;
          }
          sendJson(res, 401, { error: 'Invalid or stale relay signature.' });
          return;
        }
        if (!checkRateLimit(`relay:${device.deviceId}`, 600, 60_000)) {
          sendJson(res, 429, { error: 'Rate limit exceeded.' });
          return;
        }
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(rawBody || '{}');
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON body.' });
          return;
        }
        const channelRaw = String(body.channel || 'sms').toLowerCase();
        const channel: AlertChannel = channelRaw === 'email' ? 'email' : channelRaw === 'app_push' ? 'app_push' : 'sms';
        const parsed = parseCreditAlert(
          {
            channel,
            sender: String(body.sender || ''),
            subject: body.subject ? String(body.subject) : '',
            body: String(body.body || ''),
            receivedAtMs: Number.isFinite(Number(body.receivedAtMs)) ? Number(body.receivedAtMs) : Date.now(),
            externalMessageId: body.messageId ? String(body.messageId) : undefined,
            receivingVpa: body.receivingVpa ? String(body.receivingVpa) : undefined,
          },
          { bankFilterMode, extraTrustedSenders },
        );
        const result = store.ingestCreditAlert(parsed);
        if (result.outcome === 'matched' || result.outcome === 'unmatched') {
          onWebhookQueued?.();
        }
        sendJson(res, 200, {
          ok: true,
          outcome: result.outcome,
          accepted: parsed.accepted,
          bankCode: parsed.bankCode,
          reason: parsed.reason || null,
          eventId: result.event?.eventId || null,
          matchedOrderId: result.matchedOrder?.gatewayOrderId || null,
        });
        return;
      }

      // All remaining /v1/* endpoints require app authentication
      if (!pathname.startsWith('/v1/')) {
        if (!checkRateLimit(`public:${ip}`, 120, 60_000)) {
          sendJson(res, 429, { error: 'Rate limit exceeded.' });
          return;
        }
        sendJson(res, 404, { error: 'Not found.' });
        return;
      }

      const auth = authenticateApp(store, req, rawBody);
      if ('error' in auth) {
        if (!checkRateLimit(`app-auth-fail:${ip}`, 60, 60_000)) {
          sendJson(res, 429, { error: 'Rate limit exceeded.' });
          return;
        }
        sendJson(res, auth.status, { error: auth.error });
        return;
      }
      const { app } = auth;
      if (!checkRateLimit(`app:${app.appId}`, 600, 60_000)) {
        sendJson(res, 429, { error: 'Rate limit exceeded.' });
        return;
      }

      if (method === 'GET' && pathname === '/v1/health') {
        sendJson(res, 200, { ...store.getHealth(getImapStatus()), appId: app.appId });
        return;
      }

      if (method === 'POST' && pathname === '/v1/orders') {
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(rawBody || '{}');
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON body.' });
          return;
        }
        const externalOrderId = String(body.externalOrderId || '').trim();
        const baseAmountPaise = Number(body.baseAmountPaise);
        if (!/^[A-Za-z0-9._-]{4,80}$/.test(externalOrderId)) {
          sendJson(res, 400, { error: 'Provide a valid externalOrderId (4-80 alphanumeric/dash chars).' });
          return;
        }
        const order = store.createOrder({
          appId: app.appId,
          externalOrderId,
          baseAmountPaise,
          expiresInSeconds: body.expiresInSeconds ? Number(body.expiresInSeconds) : undefined,
          targetType: body.targetType ? String(body.targetType) : undefined,
          targetRef: body.targetRef ? String(body.targetRef) : undefined,
          label: body.label ? String(body.label) : undefined,
          merchantVpa: body.merchantVpa ? String(body.merchantVpa) : undefined,
          merchantPayeeName: body.merchantPayeeName ? String(body.merchantPayeeName) : undefined,
        });
        sendJson(res, 201, { ok: true, order });
        return;
      }

      const orderMatch = pathname.match(/^\/v1\/orders\/([A-Za-z0-9._-]{4,80})(\/cancel)?$/);
      if (orderMatch) {
        const id = orderMatch[1];
        const isCancel = Boolean(orderMatch[2]);
        if (!isCancel && method === 'GET') {
          const order = store.getOrderById(id, app.appId);
          if (!order) {
            sendJson(res, 404, { error: 'Order not found.' });
            return;
          }
          sendJson(res, 200, { ok: true, order });
          return;
        }
        if (isCancel && method === 'POST') {
          const order = store.cancelOrder(id, app.appId);
          if (!order) {
            sendJson(res, 404, { error: 'Order not found.' });
            return;
          }
          onWebhookQueued?.();
          sendJson(res, 200, { ok: true, order });
          return;
        }
      }

      if (method === 'GET' && pathname === '/v1/credits/unmatched') {
        const limit = Number(url.searchParams.get('limit') || 100);
        sendJson(res, 200, { ok: true, credits: store.listUnmatchedCredits(limit) });
        return;
      }

      const creditMatch = pathname.match(/^\/v1\/credits\/([A-Za-z0-9_-]{4,80})\/(match|dismiss)$/);
      if (creditMatch && method === 'POST') {
        const eventId = creditMatch[1];
        const action = creditMatch[2];
        if (action === 'dismiss') {
          const dismissed = store.dismissCredit(eventId, app.appId);
          if (!dismissed) {
            sendJson(res, 404, { error: 'Unmatched credit not found.' });
            return;
          }
          sendJson(res, 200, { ok: true, dismissed: true });
          return;
        }
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(rawBody || '{}');
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON body.' });
          return;
        }
        const targetOrderId = String(body.orderId || body.externalOrderId || '').trim();
        if (!targetOrderId) {
          sendJson(res, 400, { error: 'Provide orderId or externalOrderId.' });
          return;
        }
        const updatedOrder = store.manualMatchCredit(eventId, targetOrderId, app.appId, app.appId);
        onWebhookQueued?.();
        sendJson(res, 200, { ok: true, order: updatedOrder });
        return;
      }

      sendJson(res, 404, { error: 'Endpoint not found.' });
    } catch (err) {
      if (err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE') {
        sendJson(res, 413, { error: 'Request payload too large.' });
        return;
      }
      console.error('[gateway-http]', err instanceof Error ? err.message : 'unknown error');
      const msg = err instanceof Error ? err.message : 'Request failed.';
      const status = /already\s+(?:MATCHED|DISMISSED|paid)/i.test(msg) ? 409 : 400;
      sendJson(res, status, { error: msg });
    }
  });
}
