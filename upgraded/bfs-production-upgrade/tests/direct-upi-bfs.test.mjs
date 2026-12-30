import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  buildUpiUri,
  fromPaise,
  generateLinkToken,
  hashLinkToken,
  isValidUpiVpa,
  maskUtr,
  signGatewayPayload,
  toPaise,
  verifyGatewaySignature,
} from '../netlify/functions/shared/direct-upi-core.mjs';

test('toPaise and fromPaise convert INR accurately without float drift', () => {
  assert.equal(toPaise(499), 49900);
  assert.equal(toPaise('499.01'), 49901);
  assert.equal(toPaise(19.99), 1999);
  assert.equal(toPaise(0), null);
  assert.equal(toPaise(-10), null);
  assert.equal(fromPaise(49901), 499.01);
  assert.equal(fromPaise(150000), 1500);
});

test('maskUtr masks middle digits while retaining last 4 characters', () => {
  const masked = maskUtr('636011442299');
  assert.ok(masked.endsWith('2299'));
  assert.ok(!masked.includes('6360'));
});

test('isValidUpiVpa accepts valid VPAs and rejects malformed ones', () => {
  assert.equal(isValidUpiVpa('bharatfinance@pnb'), true);
  assert.equal(isValidUpiVpa('test.user@fam'), true);
  assert.equal(isValidUpiVpa('invalid-vpa'), false);
  assert.equal(isValidUpiVpa(''), false);
});

test('generateLinkToken returns unguessable URL-safe token and deterministic SHA-256 hash', () => {
  const token1 = generateLinkToken();
  const token2 = generateLinkToken();
  assert.notEqual(token1, token2);
  assert.match(token1, /^[A-Za-z0-9_-]{20,}$/);
  assert.equal(hashLinkToken(token1).length, 64);
  assert.equal(hashLinkToken(token1), hashLinkToken(token1));
  assert.notEqual(hashLinkToken(token1), hashLinkToken(token2));
});

test('buildUpiUri builds valid NPCI-compatible UPI payment URI', () => {
  const uri = buildUpiUri({
    vpa: 'bharatfinance@pnb',
    payeeName: 'Bharat Financial Services',
    amountPaise: 49901,
    ref: 'BFS-UPI-12345',
    note: 'Registration Fee',
  });
  const parsed = new URL(uri);
  assert.equal(parsed.protocol, 'upi:');
  assert.equal(parsed.searchParams.get('pa'), 'bharatfinance@pnb');
  assert.equal(parsed.searchParams.get('am'), '499.01');
  assert.equal(parsed.searchParams.get('cu'), 'INR');
  assert.equal(parsed.searchParams.get('tr'), 'BFS-UPI-12345');
});

test('signGatewayPayload and verifyGatewaySignature enforce HMAC-SHA256 and ±5m skew', () => {
  const secret = 'test-shared-secret-value';
  const rawBody = JSON.stringify({ event: 'order.paid', orderId: 'BFS-UPI-1' });
  const nowSec = String(Math.floor(Date.now() / 1000));
  const sig = signGatewayPayload(secret, nowSec, rawBody);
  const expected = crypto.createHmac('sha256', secret).update(`${nowSec}.${rawBody}`).digest('hex');
  assert.ok(sig === expected || sig === `sha256=${expected}`);

  assert.equal(
    verifyGatewaySignature({
      rawBody,
      timestamp: nowSec,
      signature: sig,
      secret,
    }),
    true,
  );
  assert.equal(
    verifyGatewaySignature({
      rawBody: rawBody + ' ',
      timestamp: nowSec,
      signature: sig,
      secret,
    }),
    false,
  );
  const stale = String(Math.floor(Date.now() / 1000) - 600);
  const staleSig = signGatewayPayload(secret, stale, rawBody);
  assert.equal(
    verifyGatewaySignature({
      rawBody,
      timestamp: stale,
      signature: staleSig,
      secret,
    }),
    false,
  );
});
