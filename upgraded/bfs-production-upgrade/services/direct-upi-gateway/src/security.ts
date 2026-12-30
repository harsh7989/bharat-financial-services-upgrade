import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function hmacSha256Hex(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function signTimestampedPayload(secret: string, timestamp: string, rawBody: string): string {
  return hmacSha256Hex(secret, `${timestamp}.${rawBody}`);
}

export function verifyTimestampedSignature(params: {
  secret: string;
  timestamp: string;
  rawBody: string;
  signature: string;
  maxSkewSeconds?: number;
  nowMs?: number;
}): boolean {
  const { secret, timestamp, rawBody, signature, maxSkewSeconds = 300, nowMs = Date.now() } = params;
  if (!secret || !timestamp || !signature) return false;
  const tsNum = Number(timestamp.trim());
  if (!Number.isFinite(tsNum) || tsNum <= 0) return false;
  const tsMs = tsNum > 1e12 ? tsNum : tsNum * 1000;
  if (Math.abs(nowMs - tsMs) > Math.max(30, maxSkewSeconds) * 1000) return false;

  const cleanSig = signature.trim().replace(/^sha256=/i, '');
  const expected = signTimestampedPayload(secret, timestamp.trim(), rawBody);
  return safeEqual(expected, cleanSig);
}

export function generateOpaqueId(prefix: string, bytes = 9): string {
  return `${prefix}_${randomBytes(bytes).toString('hex')}`;
}

export function hashApiKey(apiKey: string): string {
  return sha256Hex(`apikey:${apiKey.trim()}`);
}

export function sanitizeLogText(text: string, maxLen = 160): string {
  return String(text || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g, '[MASKED]')
    .trim()
    .slice(0, maxLen);
}

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.local') || host === '::1' || host === '0.0.0.0') return true;
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) return true;
  return false;
}

export function validateWebhookUrl(rawUrl: string, allowInsecure = false): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) throw new Error('Webhook URL is required.');
  const parsed = new URL(trimmed);
  if (allowInsecure) {
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('Webhook URL must use http or https.');
    }
    return parsed.toString();
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Webhook URL must use https.');
  }
  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new Error('Webhook URL must not target loopback or private networks.');
  }
  return parsed.toString();
}

export function buildUpiUri(params: {
  vpa: string;
  payeeName: string;
  amountPaise: number;
  ref: string;
  note: string;
}): string {
  const amount = (params.amountPaise / 100).toFixed(2);
  const qs = new URLSearchParams({
    pa: params.vpa.trim(),
    pn: params.payeeName.trim().slice(0, 60),
    am: amount,
    cu: 'INR',
    tr: params.ref.trim().slice(0, 35),
    tn: params.note.trim().slice(0, 80),
  });
  return `upi://pay?${qs.toString()}`;
}

export function isValidUpiVpa(vpa: string): boolean {
  return /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9]{2,32}$/.test(String(vpa || '').trim());
}
