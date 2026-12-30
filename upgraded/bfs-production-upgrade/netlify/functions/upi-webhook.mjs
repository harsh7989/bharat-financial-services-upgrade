import { createHash } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';
import {
  applyVerifiedUpiPayment,
  fromPaise,
  getDirectUpiConfig,
  verifyGatewaySignature,
} from './shared/direct-upi.mjs';

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const cfg = getDirectUpiConfig();
    if (!cfg.webhookSecret) {
      return json(503, { error: 'UPI webhook secret is not configured.' });
    }

    const rawBody = await request.text();
    const timestamp = request.headers.get('x-gateway-timestamp') || '';
    const signature = request.headers.get('x-gateway-signature-v2') || '';
    const deliveryId = request.headers.get('x-gateway-delivery-id') || '';
    const headerEvent = request.headers.get('x-gateway-event') || '';

    const valid = verifyGatewaySignature({
      rawBody,
      timestamp,
      signature,
      secret: cfg.webhookSecret,
      maxSkewSeconds: 300,
    });
    if (!valid) {
      return json(401, { error: 'Invalid or stale webhook signature.' });
    }

    let envelope;
    try {
      envelope = JSON.parse(rawBody);
    } catch {
      return json(400, { error: 'Invalid JSON payload.' });
    }

    const eventType = String(envelope?.event || headerEvent || '').trim().toLowerCase();
    const data = envelope?.data || {};
    const eventKey = deliveryId
      ? `dlv_${createHash('sha256').update(deliveryId).digest('hex')}`
      : `evt_${createHash('sha256').update(rawBody).digest('hex')}`;
    const eventRef = db.collection('upiWebhookEvents').doc(eventKey);

    if (eventType === 'credit.unmatched') {
      const eventId = String(data.eventId || eventKey).slice(0, 80);
      const unmatchedRef = db.collection('upiUnmatchedCredits').doc(eventId);
      await db.runTransaction(async tx => {
        const seen = await tx.get(eventRef);
        if (seen.exists) return;
        tx.create(eventRef, { eventType, deliveryId: deliveryId.slice(0, 128), receivedAt: FieldValue.serverTimestamp() });
        tx.set(
          unmatchedRef,
          {
            eventId,
            mode: envelope.mode === 'live' ? 'live' : 'test',
            bankCode: String(data.bankCode || 'generic'),
            channel: String(data.channel || 'email'),
            amountPaise: Number(data.amountPaise || 0),
            amount: fromPaise(data.amountPaise || 0),
            utr: String(data.utr || ''),
            senderVpa: String(data.senderVpa || ''),
            accountLast4: String(data.accountLast4 || ''),
            confidence: String(data.confidence || 'review'),
            trustedSender: Boolean(data.trustedSender),
            snippet: String(data.snippet || '').slice(0, 180),
            occurredAtMs: Number(data.occurredAtMs || Date.now()),
            status: 'OPEN',
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true },
        );
      });
      return json(200, { received: true, stored: 'unmatched_credit' });
    }

    const orderId = String(data.externalOrderId || '').trim();
    if (!orderId) return json(400, { error: 'Missing externalOrderId.' });

    if (eventType === 'order.paid') {
      const result = await applyVerifiedUpiPayment({
        orderId,
        amountPaidPaise: Number(data.amountPaidPaise ?? data.payableAmountPaise ?? 0),
        utr: String(data.utr || ''),
        bankCode: String(data.bankCode || ''),
        channel: String(data.channel || ''),
        paidAtMs: Number(data.paidAtMs || Date.now()),
        eventId: data.eventId ? String(data.eventId) : null,
        webhookEventRef: eventRef,
        webhookEventDoc: {
          eventType,
          orderId,
          deliveryId: deliveryId.slice(0, 128),
          utr: String(data.utr || ''),
          receivedAt: FieldValue.serverTimestamp(),
        },
      });
      if (result.missing) return json(404, { error: 'Order not found.' });
      return json(200, { received: true, ...result });
    }

    if (eventType === 'order.expired' || eventType === 'order.cancelled') {
      const nextStatus = eventType === 'order.expired' ? 'EXPIRED' : 'CANCELLED';
      const orderRef = db.collection('upiOrders').doc(orderId);
      await db.runTransaction(async tx => {
        const [seen, ordSnap] = await Promise.all([tx.get(eventRef), tx.get(orderRef)]);
        if (seen.exists || !ordSnap.exists) return;
        tx.create(eventRef, { eventType, orderId, deliveryId: deliveryId.slice(0, 128), receivedAt: FieldValue.serverTimestamp() });
        const cur = ordSnap.data();
        if (['PAID_VERIFIED', 'DUPLICATE_PAID'].includes(String(cur.status || ''))) return;
        tx.update(orderRef, { status: nextStatus, updatedAt: FieldValue.serverTimestamp() });
        if (cur.linkId) {
          tx.set(
            db.collection('upiPaymentLinks').doc(String(cur.linkId)),
            { status: nextStatus === 'CANCELLED' ? 'CANCELLED' : 'EXPIRED', updatedAt: FieldValue.serverTimestamp() },
            { merge: true },
          );
        }
      });
      return json(200, { received: true, status: nextStatus });
    }

    return json(200, { received: true, ignored: true });
  } catch (err) {
    console.error('upi-webhook', err);
    return json(err?.status || 500, { error: err.message || 'Webhook processing failed.' });
  }
};
