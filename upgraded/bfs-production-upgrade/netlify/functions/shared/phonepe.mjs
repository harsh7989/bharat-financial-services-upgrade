import { createHash, timingSafeEqual } from 'node:crypto';

let cachedToken = null;

export function phonePeEnvironment() {
  return String(process.env.PHONEPE_ENV || 'sandbox').toLowerCase() === 'production'
    ? 'production'
    : 'sandbox';
}

export function phonePeConfigured() {
  const origin = String(process.env.BFS_PUBLIC_ORIGIN || process.env.APP_ORIGIN || '').trim();
  let originReady = false;
  try {
    const parsed = new URL(origin);
    originReady = parsed.protocol === 'https:' && !parsed.username && !parsed.password &&
      parsed.pathname === '/' && !parsed.search && !parsed.hash;
  } catch {
    originReady = false;
  }
  return Boolean(
    originReady &&
    process.env.PHONEPE_CLIENT_ID &&
    process.env.PHONEPE_CLIENT_SECRET &&
    process.env.PHONEPE_CLIENT_VERSION &&
    process.env.PHONEPE_WEBHOOK_USERNAME &&
    process.env.PHONEPE_WEBHOOK_PASSWORD
  );
}

function phonePeUrls() {
  return phonePeEnvironment() === 'production'
    ? {
        api: 'https://api.phonepe.com/apis/pg',
        oauth: 'https://api.phonepe.com/apis/identity-manager',
      }
    : {
        api: 'https://api-preprod.phonepe.com/apis/pg-sandbox',
        oauth: 'https://api-preprod.phonepe.com/apis/pg-sandbox',
      };
}

async function fetchJson(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(12000) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const safeCode = String(payload?.code || payload?.error || '').slice(0, 80);
    const error = new Error('PhonePe request failed' + (safeCode ? ' (' + safeCode + ').' : '.'));
    error.status = response.status;
    error.providerCode = safeCode;
    throw error;
  }
  return payload;
}

async function getAccessToken(force = false) {
  if (!phonePeConfigured()) {
    throw Object.assign(new Error('PhonePe merchant credentials and webhook credentials are not configured.'), { status: 503 });
  }
  const now = Math.floor(Date.now() / 1000);
  if (!force && cachedToken &&
      cachedToken.environment === phonePeEnvironment() &&
      now < cachedToken.refreshAt) {
    return cachedToken.value;
  }

  const urls = phonePeUrls();
  const form = new URLSearchParams({
    client_id: process.env.PHONEPE_CLIENT_ID,
    client_secret: process.env.PHONEPE_CLIENT_SECRET,
    client_version: String(process.env.PHONEPE_CLIENT_VERSION),
    grant_type: 'client_credentials',
  });
  const result = await fetchJson(urls.oauth + '/v1/oauth/token', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    },
    body: form.toString(),
  });
  if (!result?.access_token || !result?.token_type) {
    throw Object.assign(new Error('PhonePe did not return a valid access token.'), { status: 502 });
  }
  const issuedAt = Number(result.issued_at || now);
  const expiresAt = Number(result.expires_at || (now + Number(result.expires_in || 300)));
  const refreshAt = Math.max(now + 30, Math.min(expiresAt - 60, issuedAt + Math.floor((expiresAt - issuedAt) / 2)));
  cachedToken = {
    environment: phonePeEnvironment(),
    refreshAt,
    value: result.token_type + ' ' + result.access_token,
  };
  return cachedToken.value;
}

export async function phonePeRequest(path, options = {}) {
  const urls = phonePeUrls();
  let token = await getAccessToken();
  const makeRequest = () => fetchJson(urls.api + path, {
    method: options.method || 'GET',
    headers: {
      authorization: token,
      accept: 'application/json',
      ...(options.body ? { 'content-type': 'application/json' } : {}),
    },
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
  });
  try {
    return await makeRequest();
  } catch (error) {
    if (error?.status !== 401) throw error;
    token = await getAccessToken(true);
    return makeRequest();
  }
}

export async function createPhonePeCheckout({
  merchantOrderId,
  amountPaise,
  redirectUrl,
  message,
  metaInfo = {},
}) {
  if (!Number.isSafeInteger(amountPaise) || amountPaise < 100) {
    throw Object.assign(new Error('PhonePe payment amount must be at least ₹1.00.'), { status: 400 });
  }
  const result = await phonePeRequest('/checkout/v2/pay', {
    method: 'POST',
    body: {
      merchantOrderId,
      amount: amountPaise,
      expireAfter: 1800,
      metaInfo,
      paymentFlow: {
        type: 'PG_CHECKOUT',
        message: String(message || 'Bharat Financial Services payment').slice(0, 100),
        merchantUrls: { redirectUrl },
      },
    },
  });
  if (!result?.redirectUrl || !result?.orderId) {
    throw Object.assign(new Error('PhonePe did not return a valid hosted checkout URL.'), { status: 502 });
  }
  return result;
}

export async function getPhonePeOrderStatus(merchantOrderId) {
  if (!/^[A-Za-z0-9_-]{10,80}$/.test(String(merchantOrderId || ''))) {
    throw Object.assign(new Error('Invalid PhonePe merchant order ID.'), { status: 400 });
  }
  return phonePeRequest(
    '/checkout/v2/order/' + encodeURIComponent(merchantOrderId) + '/status?details=false&errorContext=true'
  );
}

export function isValidPhonePeWebhookAuthorization(received) {
  const username = String(process.env.PHONEPE_WEBHOOK_USERNAME || '');
  const password = String(process.env.PHONEPE_WEBHOOK_PASSWORD || '');
  if (!username || !password || !received) return false;
  const expected = createHash('sha256').update(username + ':' + password).digest('hex');
  const actual = String(received).trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(actual)) return false;
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(actual, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function phonePeStatusConfirmsPayment(status, merchantOrderId, expectedAmountPaise) {
  if (!status || String(status.state || '').toUpperCase() !== 'COMPLETED') return false;
  if (status.merchantOrderId && String(status.merchantOrderId) !== String(merchantOrderId)) return false;
  if (!Number.isSafeInteger(Number(status.amount)) || Number(status.amount) !== Number(expectedAmountPaise)) return false;
  return true;
}
