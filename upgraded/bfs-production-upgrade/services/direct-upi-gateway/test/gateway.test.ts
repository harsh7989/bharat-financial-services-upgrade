import test from 'node:test';
import assert from 'node:assert/strict';
import { GatewayStore } from '../src/db.ts';
import { parseCreditAlert } from '../src/parsers/index.ts';
import { signTimestampedPayload, verifyTimestampedSignature } from '../src/security.ts';
import { createGatewayServer } from '../src/server.ts';

function makeStore() {
  const store = new GatewayStore({
    sqlitePath: ':memory:',
    mode: 'test',
    defaultMerchantVpa: 'merchant@fam',
    defaultMerchantPayeeName: 'Test Merchant',
    bankFilterMode: 'all',
    maxPaiseOffset: 2, // Small cap to test exhaustion cleanly
    defaultOrderTtlSeconds: 900,
    webhookMaxAttempts: 5,
  });
  store.upsertApp({
    appId: 'bfs',
    name: 'Bharat Financial Services',
    apiKey: 'test-api-key-bfs',
    webhookUrl: 'https://example.com/webhook',
    webhookSecret: 'test-webhook-secret-bfs',
  });
  store.upsertApp({
    appId: 'other',
    name: 'Second Project',
    apiKey: 'test-api-key-other',
    webhookUrl: 'https://other.example.com/webhook',
    webhookSecret: 'test-webhook-secret-other',
  });
  store.upsertRelayDevice('phone-1', 'relay-secret-1', 'Test Phone');
  return store;
}

test('HMAC timestamped signature rejects tampering and stale timestamps', () => {
  const secret = 'super-secret';
  const rawBody = '{"amount":49900}';
  const ts = String(Date.now());
  const sig = signTimestampedPayload(secret, ts, rawBody);

  assert.equal(verifyTimestampedSignature({ secret, timestamp: ts, rawBody, signature: sig }), true);
  assert.equal(verifyTimestampedSignature({ secret, timestamp: ts, rawBody: '{"amount":100}', signature: sig }), false);
  assert.equal(
    verifyTimestampedSignature({
      secret,
      timestamp: String(Date.now() - 10 * 60 * 1000),
      rawBody,
      signature: sig,
    }),
    false,
  );
});

test('paise-offset allocator prevents collisions, recycles cancelled/expired slots, and enforces cap', () => {
  const store = makeStore();
  const o1 = store.createOrder({ appId: 'bfs', externalOrderId: 'BFS-1', baseAmountPaise: 49900 });
  const o2 = store.createOrder({ appId: 'bfs', externalOrderId: 'BFS-2', baseAmountPaise: 49900 });
  const o3 = store.createOrder({ appId: 'other', externalOrderId: 'OTH-1', baseAmountPaise: 49900 });

  assert.equal(o1.payableAmountPaise, 49900);
  assert.equal(o2.payableAmountPaise, 49901);
  assert.equal(o3.payableAmountPaise, 49902);
  assert.throws(() => store.createOrder({ appId: 'bfs', externalOrderId: 'BFS-4', baseAmountPaise: 49900 }), /slots/i);

  // Cancelling o2 frees 49901 immediately.
  store.cancelOrder(o2.gatewayOrderId, 'bfs');
  const o4 = store.createOrder({ appId: 'bfs', externalOrderId: 'BFS-4', baseAmountPaise: 49900 });
  assert.equal(o4.payableAmountPaise, 49901);
  store.close();
});

test('auto-match, global UTR deduplication, multi-app isolation, and unmatched manual match', () => {
  const store = makeStore();
  const now = Date.now();
  const bfsOrder = store.createOrder({ appId: 'bfs', externalOrderId: 'BFS-UPI-100', baseAmountPaise: 49900 }, now);
  const otherOrder = store.createOrder({ appId: 'other', externalOrderId: 'OTH-UPI-200', baseAmountPaise: 49900 }, now);

  assert.equal(bfsOrder.payableAmountPaise, 49900);
  assert.equal(otherOrder.payableAmountPaise, 49901);
  assert.equal(store.getOrderById(bfsOrder.gatewayOrderId, 'other'), null);

  // FamApp email alert matches BFS order
  const famAlert = parseCreditAlert({
    channel: 'email',
    sender: 'no-reply@fampay.in',
    body: 'Received ₹499.00 on FamApp. Transaction ID: 636599110022.',
    receivedAtMs: now + 5000,
  });
  const m1 = store.ingestCreditAlert(famAlert, now + 5000);
  assert.equal(m1.outcome, 'matched');
  assert.equal(m1.matchedOrder?.externalOrderId, 'BFS-UPI-100');

  // Same UTR arriving via SMS channel is deduplicated
  const dupSms = parseCreditAlert({
    channel: 'sms',
    sender: 'AD-PNBSMS',
    body: 'A/c X1234 credited with Rs.499.00 Ref 636599110022.',
    receivedAtMs: now + 6000,
  });
  const m2 = store.ingestCreditAlert(dupSms, now + 6000);
  assert.equal(m2.outcome, 'duplicate');

  // Spoofed/low-confidence alert goes to UNMATCHED (never auto-matches)
  const spoof = parseCreditAlert({
    channel: 'email',
    sender: 'fake@evil.example',
    body: 'PNB Alert: Rs.499.01 credited Ref 636588887777.',
    receivedAtMs: now + 7000,
  });
  const m3 = store.ingestCreditAlert(spoof, now + 7000);
  assert.equal(m3.outcome, 'unmatched');
  assert.equal(store.listUnmatchedCredits().length, 1);

  // Manual match links unmatched credit cleanly
  const matched = store.manualMatchCredit(m3.event!.eventId, otherOrder.gatewayOrderId, 'other', 'admin', now + 8000);
  assert.equal(matched.status, 'PAID_VERIFIED');
  assert.equal(matched.utr, '636588887777');
  assert.equal(store.listUnmatchedCredits().length, 0);

  // Outbox holds queued webhooks (order.paid + credit.unmatched + order.paid)
  const due = store.getDueWebhooks(now + 10_000, 20);
  assert.ok(due.some(d => d.appId === 'bfs' && d.eventType === 'order.paid'));
  assert.ok(due.some(d => d.appId === 'other' && d.eventType === 'order.paid'));
  store.close();
});

test('HTTP server authenticates apps, accepts signed SMS relay ingest, and rejects invalid signatures', async () => {
  const store = makeStore();
  const server = createGatewayServer({
    store,
    getImapStatus: () => ({ enabled: false, connected: false, lastSyncAtMs: null }),
    bankFilterMode: 'all',
    extraTrustedSenders: [],
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    // Unauthorized call rejected
    const bad = await fetch(`${base}/v1/health`);
    assert.equal(bad.status, 401);

    // Create order via signed app request
    const createBody = JSON.stringify({ externalOrderId: 'BFS-HTTP-1', baseAmountPaise: 10000, label: 'Test Fee' });
    const ts = String(Date.now());
    const sig = signTimestampedPayload('test-webhook-secret-bfs', ts, createBody);
    const createdRes = await fetch(`${base}/v1/orders`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-app-id': 'bfs',
        'x-api-key': 'test-api-key-bfs',
        'x-timestamp': ts,
        'x-signature': sig,
      },
      body: createBody,
    });
    assert.equal(createdRes.status, 201);
    const createdJson = (await createdRes.json()) as { order: { gatewayOrderId: string; payableAmountPaise: number } };
    assert.equal(createdJson.order.payableAmountPaise, 10000);

    // Signed relay SMS auto-matches the order
    const relayBody = JSON.stringify({
      channel: 'sms',
      sender: 'AD-PNBSMS',
      body: 'A/c X1111 credited with Rs.100.00 via UPI Ref 636544332211.',
    });
    const rts = String(Date.now());
    const rsig = signTimestampedPayload('relay-secret-1', rts, relayBody);
    const relayRes = await fetch(`${base}/v1/ingest/alert`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-device-id': 'phone-1',
        'x-timestamp': rts,
        'x-signature': rsig,
      },
      body: relayBody,
    });
    assert.equal(relayRes.status, 200);
    const relayJson = (await relayRes.json()) as { outcome: string; matchedOrderId: string };
    assert.equal(relayJson.outcome, 'matched');
    assert.equal(relayJson.matchedOrderId, createdJson.order.gatewayOrderId);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
  }
});

test('multi-merchant apps never auto-match credits without matching receivingVpa', () => {
  const store = makeStore();
  store.upsertApp({
    appId: 'app-a',
    name: 'Merchant A',
    apiKey: 'key-app-a',
    webhookUrl: 'https://a.example.com/wh',
    webhookSecret: 'sec-a',
    merchantVpa: 'merchanta@fam',
    merchantPayeeName: 'Merchant A',
  });
  store.upsertApp({
    appId: 'app-b',
    name: 'Merchant B',
    apiKey: 'key-app-b',
    webhookUrl: 'https://b.example.com/wh',
    webhookSecret: 'sec-b',
    merchantVpa: 'merchantb@fam',
    merchantPayeeName: 'Merchant B',
  });

  const now = Date.now();
  const orderA = store.createOrder({ appId: 'app-a', externalOrderId: 'A-1', baseAmountPaise: 25000 }, now);

  // Without receivingVpa across multiple active VPAs -> MUST remain unmatched
  const ambiguous = parseCreditAlert({
    channel: 'email',
    sender: 'no-reply@fampay.in',
    body: 'Received ₹250.00 on FamApp. Transaction ID: 777711112222.',
    receivedAtMs: now + 5000,
  });
  const r1 = store.ingestCreditAlert(ambiguous, now + 5000);
  assert.equal(r1.outcome, 'unmatched');

  // With wrong receivingVpa (Merchant B) -> MUST remain unmatched, never credit Merchant A
  const wrongMerchant = parseCreditAlert({
    channel: 'email',
    sender: 'no-reply@fampay.in',
    body: 'Received ₹250.00 on FamApp. Transaction ID: 777711113333.',
    receivedAtMs: now + 6000,
    receivingVpa: 'merchantb@fam',
  });
  const r2 = store.ingestCreditAlert(wrongMerchant, now + 6000);
  assert.equal(r2.outcome, 'unmatched');

  // With exact receivingVpa (Merchant A) -> matches Merchant A order
  const rightMerchant = parseCreditAlert({
    channel: 'email',
    sender: 'no-reply@fampay.in',
    body: 'Received ₹250.00 on FamApp. Transaction ID: 777711114444.',
    receivedAtMs: now + 7000,
    receivingVpa: 'MerchantA@fam',
  });
  const r3 = store.ingestCreditAlert(rightMerchant, now + 7000);
  assert.equal(r3.outcome, 'matched');
  assert.equal(r3.matchedOrder?.gatewayOrderId, orderA.gatewayOrderId);
  store.close();
});

test('createOrder enqueues order.expired webhooks when reclaiming stale expired slots', () => {
  const store = makeStore();
  const t0 = Date.now();
  const expiredOrder = store.createOrder(
    { appId: 'bfs', externalOrderId: 'BFS-STALE-1', baseAmountPaise: 30000, expiresInSeconds: 120 },
    t0,
  );
  const t1 = t0 + 180_000;
  const freshOrder = store.createOrder(
    { appId: 'bfs', externalOrderId: 'BFS-FRESH-1', baseAmountPaise: 30000, expiresInSeconds: 120 },
    t1,
  );

  assert.equal(freshOrder.payableAmountPaise, 30000);
  assert.equal(store.getOrderById(expiredOrder.gatewayOrderId, 'bfs')?.status, 'EXPIRED');
  const due = store.getDueWebhooks(t1 + 1000, 20);
  const expiredWebhook = due.find(
    d => d.eventType === 'order.expired' && d.payloadJson.includes(expiredOrder.gatewayOrderId),
  );
  assert.ok(expiredWebhook, 'Expected order.expired webhook when stale slot was reclaimed during createOrder');
  store.close();
});

test('public /healthz floods from one X-Real-IP do not throttle authenticated /v1/health or other IPs, and duplicate manual match returns 409', async () => {
  const store = makeStore();
  const server = createGatewayServer({
    store,
    getImapStatus: () => ({ enabled: false, connected: false, lastSyncAtMs: null }),
    bankFilterMode: 'all',
    extraTrustedSenders: [],
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    // Exhaust /healthz limit for 203.0.113.10
    let lastStatus = 200;
    for (let i = 0; i < 121; i += 1) {
      const res = await fetch(`${base}/healthz`, { headers: { 'x-real-ip': '203.0.113.10' } });
      lastStatus = res.status;
    }
    assert.equal(lastStatus, 429);

    // Different client IP still gets 200 on /healthz
    const otherIp = await fetch(`${base}/healthz`, { headers: { 'x-real-ip': '203.0.113.99' } });
    assert.equal(otherIp.status, 200);

    // Even same IP can still call authenticated /v1/health without being starved by /healthz
    const authed = await fetch(`${base}/v1/health`, {
      headers: {
        'x-real-ip': '203.0.113.10',
        'x-app-id': 'bfs',
        'x-api-key': 'test-api-key-bfs',
      },
    });
    assert.equal(authed.status, 200);

    // Duplicate manual match returns HTTP 409 Conflict
    const now = Date.now();
    const o1 = store.createOrder({ appId: 'bfs', externalOrderId: 'BFS-CONF-1', baseAmountPaise: 11100 }, now);
    const o2 = store.createOrder({ appId: 'bfs', externalOrderId: 'BFS-CONF-2', baseAmountPaise: 11200 }, now);
    const spoof = parseCreditAlert({
      channel: 'email',
      sender: 'unknown@example.com',
      body: 'Received Rs.111.00 credited to account.',
      receivedAtMs: now + 1000,
    });
    const ingested = store.ingestCreditAlert(spoof, now + 1000);
    assert.equal(ingested.outcome, 'unmatched');

    const match1 = await fetch(`${base}/v1/credits/${ingested.event!.eventId}/match`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-app-id': 'bfs',
        'x-api-key': 'test-api-key-bfs',
      },
      body: JSON.stringify({ orderId: o1.gatewayOrderId }),
    });
    assert.equal(match1.status, 200);

    const match2 = await fetch(`${base}/v1/credits/${ingested.event!.eventId}/match`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-app-id': 'bfs',
        'x-api-key': 'test-api-key-bfs',
      },
      body: JSON.stringify({ orderId: o2.gatewayOrderId }),
    });
    assert.equal(match2.status, 409);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
  }
});

