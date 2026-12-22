import { createHmac, timingSafeEqual } from 'node:crypto';

function normalizedBaseUrl(value, label) {
  const raw = String(value || '').trim().replace(/\/+$/, '');
  let parsed;
  try { parsed = new URL(raw); }
  catch { throw Object.assign(new Error(label + ' must be a valid HTTPS URL.'), { status: 503 }); }
  const localHttp = parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname);
  if ((parsed.protocol !== 'https:' && !localHttp) || parsed.username || parsed.password ||
      parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw Object.assign(new Error(label + ' must be a clean HTTPS origin.'), { status: 503 });
  }
  return parsed.origin;
}

export function youpiEnvironment() {
  return String(process.env.YOUPI_ENV || 'sandbox').toLowerCase() === 'production'
    ? 'production'
    : 'sandbox';
}

export function youpiConfigured() {
  if (process.env.YOUPI_ENABLED !== 'true') return false;
  try {
    normalizedBaseUrl(process.env.YOUPI_API_URL, 'YOUPI_API_URL');
    normalizedBaseUrl(process.env.YOUPI_CHECKOUT_ORIGIN || process.env.YOUPI_API_URL, 'YOUPI_CHECKOUT_ORIGIN');
    return Boolean(
      String(process.env.YOUPI_MERCHANT_ID || '').trim() &&
      String(process.env.YOUPI_MERCHANT_API_KEY || '').trim() &&
      String(process.env.YOUPI_WEBHOOK_SECRET || '').trim()
    );
  } catch {
    return false;
  }
}

export function parseINRAmountToPaise(value) {
  const raw = String(value ?? '').trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) return null;
  const [rupees, fraction = ''] = raw.split('.');
  const amount = Number(rupees) * 100 + Number((fraction + '00').slice(0, 2));
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

export function formatINRFromPaise(value) {
  const paise = Number(value);
  if (!Number.isSafeInteger(paise) || paise <= 0) throw new Error('Amount must be a positive integer number of paise.');
  return (paise / 100).toFixed(2);
}

function apiBase() {
  if (!youpiConfigured()) {
    throw Object.assign(new Error('YouPI PG is not configured. Complete gateway setup and add its credentials to Netlify.'), { status: 503 });
  }
  return normalizedBaseUrl(process.env.YOUPI_API_URL, 'YOUPI_API_URL');
}

function requestHeaders({ idempotencyKey = null } = {}) {
  return {
    accept: 'application/json',
    'content-type': 'application/json',
    'X-Merchant-Id': String(process.env.YOUPI_MERCHANT_ID).trim(),
    'X-Merchant-Key': String(process.env.YOUPI_MERCHANT_API_KEY).trim(),
    ...(idempotencyKey ? { 'Idempotency-Key': String(idempotencyKey) } : {}),
  };
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(12000),
    cache: 'no-store',
  });
  const raw = await response.text();
  let payload = {};
  try { payload = raw ? JSON.parse(raw) : {}; } catch {}
  if (!response.ok) {
    const safeCode = String(payload?.code || payload?.error || '').slice(0, 100);
    throw Object.assign(
      new Error('YouPI PG request failed' + (safeCode ? ' (' + safeCode + ').' : ' (HTTP ' + response.status + ').')),
      { status: response.status }
    );
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw Object.assign(new Error('YouPI PG returned an invalid response.'), { status: 502 });
  }
  return payload;
}

export async function createYoupiPayment({
  orderId,
  amountPaise,
  returnUrl,
  description,
  customer = {},
  metadata = {},
}) {
  if (!/^[A-Za-z0-9_-]{10,100}$/.test(String(orderId || ''))) {
    throw Object.assign(new Error('Invalid BFS payment order ID.'), { status: 400 });
  }
  if (!Number.isSafeInteger(amountPaise) || amountPaise < 100 || amountPaise > 100000000) {
    throw Object.assign(new Error('YouPI payment amount must be between ₹1 and ₹10,00,000.'), { status: 400 });
  }

  const base = apiBase();
  let parsedReturn;
  try { parsedReturn = new URL(String(returnUrl || '')); }
  catch { throw Object.assign(new Error('BFS payment return URL is invalid.'), { status: 500 }); }
  const publicOrigin = normalizedBaseUrl(process.env.BFS_PUBLIC_ORIGIN, 'BFS_PUBLIC_ORIGIN');
  if (parsedReturn.protocol !== 'https:' || parsedReturn.origin !== publicOrigin ||
      parsedReturn.username || parsedReturn.password) {
    throw Object.assign(new Error('BFS payment return URL must use the configured public BFS origin.'), { status: 500 });
  }

  const body = {
    orderId: String(orderId),
    amount: formatINRFromPaise(amountPaise),
    currency: 'INR',
    returnUrl: parsedReturn.href,
    description: String(description || 'Bharat Financial Services payment').slice(0, 140),
    customer: {
      ...(customer.name ? { name: String(customer.name).slice(0, 100) } : {}),
      ...(customer.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(customer.email))
        ? { email: String(customer.email).trim().slice(0, 254) } : {}),
      ...(customer.phoneNumber ? { phoneNumber: String(customer.phoneNumber).replace(/\D/g, '').slice(-10) } : {}),
    },
    metadata: Object.fromEntries(Object.entries(metadata || {}).filter(([key, value]) =>
      /^[A-Za-z0-9_]{1,40}$/.test(key) && ['string', 'number', 'boolean'].includes(typeof value)
    ).slice(0, 12)),
  };

  const result = await fetchJson(base + '/api/v1/payments', {
    method: 'POST',
    headers: requestHeaders({ idempotencyKey: orderId }),
    body: JSON.stringify(body),
  });

  if (String(result.orderId || '') !== String(orderId) ||
      !result.paymentId || typeof result.paymentId !== 'string' ||
      !result.checkoutUrl || typeof result.checkoutUrl !== 'string') {
    throw Object.assign(new Error('YouPI PG did not return the expected payment ID, order ID and checkout URL.'), { status: 502 });
  }

  let checkout;
  try { checkout = new URL(result.checkoutUrl); }
  catch { throw Object.assign(new Error('YouPI PG returned an invalid checkout URL.'), { status: 502 }); }
  const expectedCheckoutOrigin = normalizedBaseUrl(
    process.env.YOUPI_CHECKOUT_ORIGIN || process.env.YOUPI_API_URL,
    'YOUPI_CHECKOUT_ORIGIN'
  );
  if (checkout.protocol !== 'https:' || checkout.origin !== expectedCheckoutOrigin ||
      checkout.username || checkout.password) {
    throw Object.assign(new Error('YouPI PG checkout URL did not match the configured checkout origin.'), { status: 502 });
  }

  const returnedPaise = result.amountPaise !== undefined
    ? Number(result.amountPaise)
    : parseINRAmountToPaise(result.amount);
  if (returnedPaise !== null && returnedPaise !== undefined && returnedPaise !== amountPaise) {
    throw Object.assign(new Error('YouPI PG returned an amount that does not match this BFS payment.'), { status: 502 });
  }

  return {
    paymentId: result.paymentId,
    orderId: String(result.orderId),
    checkoutUrl: checkout.href,
    amountPaise,
    status: String(result.status || 'INITIATED').toUpperCase(),
    queuePosition: Number(result.queuePosition || 0),
  };
}

export async function getYoupiPayment(paymentId) {
  if (!/^[A-Za-z0-9_-]{10,100}$/.test(String(paymentId || ''))) {
    throw Object.assign(new Error('Invalid YouPI payment ID.'), { status: 400 });
  }
  const base = apiBase();
  const response = await fetchJson(base + '/api/v1/payments/' + encodeURIComponent(paymentId), {
    method: 'GET',
    headers: {
      accept: 'application/json',
      'X-Merchant-Id': String(process.env.YOUPI_MERCHANT_ID).trim(),
      'X-Merchant-Key': String(process.env.YOUPI_MERCHANT_API_KEY).trim(),
    },
  });
  return response;
}

function constantTimeHexEqual(expectedHex, receivedHex) {
  if (!/^[a-f0-9]{64}$/i.test(String(expectedHex || '')) ||
      !/^[a-f0-9]{64}$/i.test(String(receivedHex || ''))) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  const received = Buffer.from(receivedHex, 'hex');
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export function verifyYoupiWebhook({
  rawBody,
  signature,
  signatureV2,
  timestamp,
  deliveryId,
  eventHeader,
}) {
  const secret = String(process.env.YOUPI_WEBHOOK_SECRET || '');
  if (!secret || typeof rawBody !== 'string' || !signature && !signatureV2) {
    throw Object.assign(new Error('YouPI webhook authentication is not configured.'), { status: 401 });
  }

  let parsed;
  try { parsed = JSON.parse(rawBody); }
  catch { throw Object.assign(new Error('Invalid YouPI webhook JSON.'), { status: 400 }); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Object.assign(new Error('Invalid YouPI webhook event.'), { status: 400 });
  }

  const ts = String(timestamp || parsed.timestamp || '').trim();
  const bodyTs = String(parsed.timestamp ?? '').trim();
  if (ts && bodyTs && ts !== bodyTs) {
    throw Object.assign(new Error('YouPI webhook timestamp header does not match the signed payload.'), { status: 401 });
  }
  if (ts) {
    const value = Number(ts);
    if (!Number.isFinite(value) || Math.abs(Date.now() - value) > 2 * 60 * 60 * 1000) {
      throw Object.assign(new Error('YouPI webhook timestamp is outside the accepted delivery retry window.'), { status: 401 });
    }
  }

  const rawExpected = createHmac('sha256', secret).update(rawBody).digest('hex');
  const v2Expected = ts
    ? createHmac('sha256', secret).update(ts + '.' + rawBody).digest('hex')
    : null;
  const sig = String(signature || '').replace(/^sha256=/i, '').trim();
  const sigV2 = String(signatureV2 || '').replace(/^sha256=/i, '').trim();
  const valid = constantTimeHexEqual(rawExpected, sig) ||
    Boolean(v2Expected && constantTimeHexEqual(v2Expected, sigV2));
  if (!valid) throw Object.assign(new Error('Invalid YouPI webhook signature.'), { status: 401 });

  const headerDelivery = String(deliveryId || '').trim();
  const payloadDelivery = String(parsed.deliveryId || '').trim();
  if (!headerDelivery || !payloadDelivery || headerDelivery !== payloadDelivery ||
      !/^[A-Za-z0-9_-]{8,120}$/.test(headerDelivery)) {
    throw Object.assign(new Error('YouPI webhook delivery ID is missing or inconsistent.'), { status: 401 });
  }
  const headerEvent = String(eventHeader || '').trim();
  if (headerEvent && headerEvent !== String(parsed.event || '').trim()) {
    throw Object.assign(new Error('YouPI webhook event header does not match the signed payload.'), { status: 401 });
  }
  return parsed;
}

export function youpiEventIsReconciled(event, expectedOrderId, expectedPaymentId, expectedAmountPaise) {
  const state = String(event?.event || event?.status || '').toUpperCase();
  if (state !== 'RECONCILED' ||
      String(event?.method || '').toUpperCase() !== 'UPI' ||
      String(event?.settlementState || '').toUpperCase() !== 'RECONCILED' ||
      String(event?.orderId || '') !== String(expectedOrderId || '') ||
      String(event?.currency || 'INR').toUpperCase() !== 'INR') return false;

  const amountPaise = Number(event?.amountPaise);
  if (!Number.isSafeInteger(amountPaise) || amountPaise !== Number(expectedAmountPaise)) return false;
  if (expectedPaymentId && String(event?.paymentId || '') !== String(expectedPaymentId)) return false;
  return true;
}

export function normalizeYoupiLifecycleEvent(payload) {
  const value = String(payload?.event || payload?.status || '').toUpperCase();
  if (value === 'OBSERVED_SUCCESS') return 'OBSERVED_SUCCESS';
  if (value === 'RECONCILED') return 'RECONCILED';
  if (value === 'MANUAL_REVIEW') return 'MANUAL_REVIEW';
  if (['FAILED', 'EXPIRED', 'CANCELLED'].includes(value)) return value;
  return 'UNKNOWN';
}
