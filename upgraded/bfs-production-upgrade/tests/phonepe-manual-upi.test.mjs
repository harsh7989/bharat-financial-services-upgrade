import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  buildManualUpiUri, formatINRFromPaise, parseINRAmountToPaise, isValidManualUpiUtr,
  normalizeManualUpiUtr, manualUpiUtrLockId, createManualUpiOrderId,
} from '../netlify/functions/shared/manual-upi.mjs';
import {
  isValidPhonePeWebhookAuthorization, phonePeConfigured,
  phonePeStatusConfirmsPayment,
} from '../netlify/functions/shared/phonepe.mjs';

test('manual UPI intent contains the fixed INR amount and unique reference', () => {
  const orderId = createManualUpiOrderId();
  assert.match(orderId, /^bfsupi_[a-f0-9]{32}$/);
  const uri = buildManualUpiUri({
    vpa: 'bharatfinance@okaxis',
    payeeName: 'Bharat Financial Services',
    amountPaise: 49900,
    orderId,
    note: 'BFS registration fee',
  });
  const parsed = new URL(uri);
  assert.equal(parsed.protocol, 'upi:');
  assert.equal(parsed.hostname, 'pay');
  assert.equal(parsed.searchParams.get('pa'), 'bharatfinance@okaxis');
  assert.equal(parsed.searchParams.get('pn'), 'Bharat Financial Services');
  assert.equal(parsed.searchParams.get('am'), '499.00');
  assert.equal(parsed.searchParams.get('cu'), 'INR');
  assert.equal(parsed.searchParams.get('tr'), orderId.slice(0, 35));
  assert.equal(parsed.searchParams.get('tr').length, 35);
});

test('INR amount parser accepts only exact two-decimal values and returns integer paise', () => {
  assert.equal(parseINRAmountToPaise('499'), 49900);
  assert.equal(parseINRAmountToPaise('499.0'), 49900);
  assert.equal(parseINRAmountToPaise('499.99'), 49999);
  assert.equal(parseINRAmountToPaise('0.01'), 1);
  assert.equal(parseINRAmountToPaise('499.001'), null);
  assert.equal(parseINRAmountToPaise('499abc'), null);
  assert.equal(parseINRAmountToPaise('-1.00'), null);
  assert.equal(parseINRAmountToPaise('0'), null);
});

test('manual UPI amount and VPA validation rejects invalid data', () => {
  assert.equal(formatINRFromPaise(12345), '123.45');
  assert.throws(() => formatINRFromPaise(-1));
  assert.throws(() => buildManualUpiUri({
    vpa: 'not-a-vpa', payeeName: 'BFS', amountPaise: 100, orderId: 'test-order',
  }));
});

test('manual UTR normalization and uniqueness key are deterministic', () => {
  assert.equal(normalizeManualUpiUtr('  abc 123 456 '), 'ABC123456');
  assert.equal(isValidManualUpiUtr('ABC123456'), true);
  assert.equal(isValidManualUpiUtr('ABC 123'), true);
  assert.equal(isValidManualUpiUtr('123'), false);
  assert.equal(isValidManualUpiUtr('ABC#123456'), false);
  assert.equal(manualUpiUtrLockId('ABC123456'), manualUpiUtrLockId(' abc 123456 '));
  assert.notEqual(manualUpiUtrLockId('ABC123456'), manualUpiUtrLockId('ABC123457'));
});

test('PhonePe success requires COMPLETED, the correct merchant order and exact paise amount', () => {
  const orderId = 'bfspp_' + 'a'.repeat(32);
  assert.equal(phonePeStatusConfirmsPayment({
    merchantOrderId: orderId, state: 'COMPLETED', amount: 49900,
  }, orderId, 49900), true);
  assert.equal(phonePeStatusConfirmsPayment({
    merchantOrderId: orderId, state: 'PENDING', amount: 49900,
  }, orderId, 49900), false);
  assert.equal(phonePeStatusConfirmsPayment({
    merchantOrderId: 'another-order', state: 'COMPLETED', amount: 49900,
  }, orderId, 49900), false);
  assert.equal(phonePeStatusConfirmsPayment({
    merchantOrderId: orderId, state: 'COMPLETED', amount: 49901,
  }, orderId, 49900), false);
});

test('PhonePe webhook authorization matches the official SHA-256 username:password format', () => {
  const previousUser = process.env.PHONEPE_WEBHOOK_USERNAME;
  const previousPass = process.env.PHONEPE_WEBHOOK_PASSWORD;
  process.env.PHONEPE_WEBHOOK_USERNAME = 'bfs-webhook-user';
  process.env.PHONEPE_WEBHOOK_PASSWORD = 'test-only-webhook-password';
  const valid = createHash('sha256').update('bfs-webhook-user:test-only-webhook-password').digest('hex');
  assert.equal(isValidPhonePeWebhookAuthorization(valid), true);
  assert.equal(isValidPhonePeWebhookAuthorization(valid.toUpperCase()), true);
  assert.equal(isValidPhonePeWebhookAuthorization('0'.repeat(64)), false);
  if (previousUser === undefined) delete process.env.PHONEPE_WEBHOOK_USERNAME;
  else process.env.PHONEPE_WEBHOOK_USERNAME = previousUser;
  if (previousPass === undefined) delete process.env.PHONEPE_WEBHOOK_PASSWORD;
  else process.env.PHONEPE_WEBHOOK_PASSWORD = previousPass;
});

test('PhonePe only advertises as configured when both API and webhook credentials exist', () => {
  const names = ['PHONEPE_CLIENT_ID','PHONEPE_CLIENT_SECRET','PHONEPE_CLIENT_VERSION','PHONEPE_WEBHOOK_USERNAME','PHONEPE_WEBHOOK_PASSWORD','BFS_PUBLIC_ORIGIN'];
  const previous = Object.fromEntries(names.map(name=>[name,process.env[name]]));
  for (const name of names) process.env[name] = 'test';
  process.env.BFS_PUBLIC_ORIGIN = 'https://bharatfinance.capital';
  assert.equal(phonePeConfigured(), true);
  process.env.BFS_PUBLIC_ORIGIN = 'http://bharatfinance.capital';
  assert.equal(phonePeConfigured(), false);
  process.env.BFS_PUBLIC_ORIGIN = 'https://bharatfinance.capital';
  delete process.env.PHONEPE_WEBHOOK_PASSWORD;
  assert.equal(phonePeConfigured(), false);
  for (const name of names) {
    if (previous[name] === undefined) delete process.env[name];
    else process.env[name] = previous[name];
  }
});
