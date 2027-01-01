import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const PAID_APPLICATION_STATUSES = new Set([
  'manual_verification_pending',
  'additional_information_requested',
  'payment_completed',
  'approved',
  'rejected',
]);

export function getDirectUpiConfig() {
  const gatewayUrl = String(process.env.UPI_GATEWAY_URL || '').trim().replace(/\/+$/, '');
  const appId = String(process.env.UPI_APP_ID || 'bfs').trim();
  const apiKey = String(process.env.UPI_API_KEY || '').trim();
  const webhookSecret = String(process.env.UPI_WEBHOOK_SECRET || '').trim();
  const mode = process.env.UPI_MODE === 'live' ? 'live' : 'test';
  const merchantVpa = String(process.env.UPI_MERCHANT_VPA || '').trim();
  const merchantName = String(process.env.UPI_MERCHANT_NAME || 'Bharat Financial Services').trim();
  const configured = Boolean(gatewayUrl && apiKey && webhookSecret);
  return { gatewayUrl, appId, apiKey, webhookSecret, mode, merchantVpa, merchantName, configured };
}

export function toPaise(amountInr) {
  const num = Number(amountInr);
  if (!Number.isFinite(num) || num <= 0) return null;
  const paise = Math.round(num * 100);
  return Number.isSafeInteger(paise) && paise >= 100 ? paise : null;
}

export function fromPaise(paise) {
  return Number((Number(paise || 0) / 100).toFixed(2));
}

export function buildUpiUri({ vpa, payeeName, amountPaise, ref, note }) {
  const params = new URLSearchParams({
    pa: String(vpa || '').trim(),
    pn: String(payeeName || 'Bharat Financial Services').trim().slice(0, 60),
    am: fromPaise(amountPaise).toFixed(2),
    cu: 'INR',
    tr: String(ref || '').trim().slice(0, 35),
    tn: String(note || 'BFS Payment').trim().slice(0, 80),
  });
  return `upi://pay?${params.toString()}`;
}

export function isValidUpiVpa(vpa) {
  return /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9]{2,32}$/.test(String(vpa || '').trim());
}

export function generateLinkToken() {
  return randomBytes(18).toString('base64url'); // 144-bit unguessable token
}

export function hashLinkToken(token) {
  return createHash('sha256').update(`upi-link:${String(token || '').trim()}`).digest('hex');
}

export function maskUtr(utr) {
  const clean = String(utr || '').trim();
  if (clean.length <= 4) return clean;
  return `${'•'.repeat(Math.max(0, clean.length - 4))}${clean.slice(-4)}`;
}

export function signGatewayPayload(secret, timestamp, rawBody) {
  return createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
}

export function verifyGatewaySignature({ rawBody, timestamp, signature, secret, maxSkewSeconds = 300 }) {
  if (!secret || !timestamp || !signature) return false;
  const numericTs = Number(String(timestamp).trim());
  if (!Number.isFinite(numericTs) || numericTs <= 0) return false;
  const tsMs = numericTs > 1e12 ? numericTs : numericTs * 1000;
  if (Math.abs(Date.now() - tsMs) > Math.max(30, maxSkewSeconds) * 1000) return false;

  const expected = signGatewayPayload(secret, String(timestamp).trim(), rawBody);
  const received = String(signature).trim().replace(/^sha256=/i, '');
  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a, b);
}
