import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  parseINRAmountToPaise,
  formatINRFromPaise,
  youpiEventIsReconciled,
  normalizeYoupiLifecycleEvent,
  verifyYoupiWebhook,
  youpiConfigured,
  youpiEnvironment,
} from '../netlify/functions/shared/youpi.mjs';

test('YouPI INR amount parsing uses integer paise and rejects malformed amounts', () => {
  assert.equal(parseINRAmountToPaise('499'), 49900);
  assert.equal(parseINRAmountToPaise('499.9'), 49990);
  assert.equal(parseINRAmountToPaise('499.99'), 49999);
  assert.equal(parseINRAmountToPaise('0.01'), 1);
  assert.equal(parseINRAmountToPaise('499.001'), null);
  assert.equal(parseINRAmountToPaise('-1'), null);
  assert.equal(parseINRAmountToPaise('1e3'), null);
  assert.equal(formatINRFromPaise(49900), '499.00');
  assert.throws(() => formatINRFromPaise(-1));
});

test('YouPI does not treat observed alerts or COD success as reconciled UPI', () => {
  const base = {
    event: 'OBSERVED_SUCCESS', method: 'UPI', settlementState: 'NOT_RECONCILED',
    orderId: 'bfsyp_' + 'a'.repeat(32), paymentId: 'gateway-payment-id',
    amountPaise: 49900, currency: 'INR',
  };
  assert.equal(youpiEventIsReconciled(base, base.orderId, base.paymentId, 49900), false);
  assert.equal(youpiEventIsReconciled({ ...base, event: 'SUCCESS', settlementState: 'NOT_BANK_SETTLEMENT' }, base.orderId, base.paymentId, 49900), false);
  assert.equal(youpiEventIsReconciled({ ...base, event: 'RECONCILED', settlementState: 'RECONCILED' }, base.orderId, base.paymentId, 49900), true);
  assert.equal(youpiEventIsReconciled({ ...base, event: 'RECONCILED', settlementState: 'RECONCILED', amountPaise: 49899 }, base.orderId, base.paymentId, 49900), false);
});

test('YouPI lifecycle event mapping is deliberately restrictive', () => {
  assert.equal(normalizeYoupiLifecycleEvent({ event: 'OBSERVED_SUCCESS' }), 'OBSERVED_SUCCESS');
  assert.equal(normalizeYoupiLifecycleEvent({ event: 'RECONCILED' }), 'RECONCILED');
  assert.equal(normalizeYoupiLifecycleEvent({ event: 'MANUAL_REVIEW' }), 'MANUAL_REVIEW');
  assert.equal(normalizeYoupiLifecycleEvent({ event: 'SUCCESS', method: 'UPI' }), 'UNKNOWN');
});

test('YouPI webhook requires raw-body HMAC, timestamp consistency and matching delivery id', () => {
  const secret = 'test-webhook-secret';
  process.env.YOUPI_WEBHOOK_SECRET = secret;
  const now = String(Date.now());
  const body = JSON.stringify({
    event: 'RECONCILED', orderId: 'bfsyp_' + 'b'.repeat(32), paymentId: 'gateway-payment-id',
    method: 'UPI', settlementState: 'RECONCILED', amountPaise: 49900, currency: 'INR',
    timestamp: now, deliveryId: 'delivery_test_123',
  });
  const sig = 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
  const parsed = verifyYoupiWebhook({
    rawBody: body, signature: sig, timestamp: now,
    deliveryId: 'delivery_test_123', eventHeader: 'RECONCILED',
  });
  assert.equal(parsed.event, 'RECONCILED');
  assert.throws(() => verifyYoupiWebhook({
    rawBody: body, signature: sig, timestamp: now,
    deliveryId: 'delivery_other_123', eventHeader: 'RECONCILED',
  }));
  assert.throws(() => verifyYoupiWebhook({
    rawBody: body, signature: 'sha256=' + '0'.repeat(64), timestamp: now,
    deliveryId: 'delivery_test_123', eventHeader: 'RECONCILED',
  }));
  delete process.env.YOUPI_WEBHOOK_SECRET;
});

test('YouPI is unavailable until explicitly enabled with all HTTPS merchant settings', () => {
  const keys = [
    'YOUPI_ENABLED', 'YOUPI_ENV', 'YOUPI_API_URL', 'YOUPI_CHECKOUT_ORIGIN',
    'YOUPI_MERCHANT_ID', 'YOUPI_MERCHANT_API_KEY', 'YOUPI_WEBHOOK_SECRET',
  ];
  const prior = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  try {
    for (const key of keys) delete process.env[key];
    assert.equal(youpiConfigured(), false);
    process.env.YOUPI_ENABLED = 'true';
    process.env.YOUPI_ENV = 'sandbox';
    process.env.YOUPI_API_URL = 'https://api.youpi.test';
    process.env.YOUPI_CHECKOUT_ORIGIN = 'https://pay.youpi.test';
    process.env.YOUPI_MERCHANT_ID = 'merchant-test';
    process.env.YOUPI_MERCHANT_API_KEY = 'server-only-test-key';
    process.env.YOUPI_WEBHOOK_SECRET = 'server-only-webhook-secret';
    assert.equal(youpiConfigured(), true);
    assert.equal(youpiEnvironment(), 'sandbox');
    process.env.YOUPI_API_URL = 'http://public-insecure.example';
    assert.equal(youpiConfigured(), false);
    process.env.YOUPI_API_URL = 'https://api.youpi.test';
    process.env.YOUPI_ENABLED = 'false';
    assert.equal(youpiConfigured(), false);
  } finally {
    for (const key of keys) {
      if (prior[key] === undefined) delete process.env[key];
      else process.env[key] = prior[key];
    }
  }
});

test('YouPI v2 HMAC verifies timestamp-bound raw body signatures', () => {
  const secret = 'test-webhook-secret-v2';
  process.env.YOUPI_WEBHOOK_SECRET = secret;
  try {
    const now = String(Date.now());
    const body = JSON.stringify({
      event: 'OBSERVED_SUCCESS',
      orderId: 'bfsyp_' + 'c'.repeat(32),
      paymentId: 'gateway-payment-v2',
      method: 'UPI',
      settlementState: 'NOT_RECONCILED',
      amountPaise: 49900,
      currency: 'INR',
      timestamp: now,
      deliveryId: 'delivery_test_v2',
    });
    const signatureV2 = 'sha256=' + createHmac('sha256', secret).update(now + '.' + body).digest('hex');
    const parsed = verifyYoupiWebhook({
      rawBody: body,
      signatureV2,
      timestamp: now,
      deliveryId: 'delivery_test_v2',
      eventHeader: 'OBSERVED_SUCCESS',
    });
    assert.equal(parsed.event, 'OBSERVED_SUCCESS');
    assert.throws(() => verifyYoupiWebhook({
      rawBody: body,
      signatureV2,
      timestamp: String(Number(now) - 3 * 60 * 60 * 1000),
      deliveryId: 'delivery_test_v2',
      eventHeader: 'OBSERVED_SUCCESS',
    }));
  } finally {
    delete process.env.YOUPI_WEBHOOK_SECRET;
  }
});
