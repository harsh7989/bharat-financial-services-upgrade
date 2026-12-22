import { db, FieldValue } from './shared/admin.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';
import { verifyYoupiWebhook } from './shared/youpi.mjs';
import { applyYoupiEvent } from './shared/youpi-reconciliation.mjs';

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const rawBody = await request.text();
    const event = verifyYoupiWebhook({
      rawBody,
      signature: request.headers.get('x-gateway-signature'),
      signatureV2: request.headers.get('x-gateway-signature-v2'),
      timestamp: request.headers.get('x-gateway-timestamp'),
      deliveryId: request.headers.get('x-gateway-delivery-id'),
      eventHeader: request.headers.get('x-gateway-event'),
    });

    const orderId = String(event.orderId || '');
    if (!/^bfsyp_[a-f0-9]{32}$/.test(orderId)) {
      return json(200, { received: true, ignored: true, reason: 'unknown_order' });
    }

    const deliveryId = String(event.deliveryId);
    const deliveryRef = db.collection('youpiWebhookDeliveries').doc(deliveryId);
    const existing = await deliveryRef.get();
    if (existing.exists) return json(200, { received: true, duplicate: true });

    // applyYoupiEvent is itself transactionally idempotent. Persist the delivery
    // marker with a transaction as a second layer so concurrent retries are safe.
    const applied = await applyYoupiEvent(event);
    const recorded = await db.runTransaction(async tx => {
      const current = await tx.get(deliveryRef);
      if (current.exists) return false;
      tx.create(deliveryRef, {
        orderId,
        event: String(event.event || ''),
        processedAt: FieldValue.serverTimestamp(),
        providerPaymentId: String(event.paymentId || ''),
      });
      return true;
    });
    if (!recorded) return json(200, { received: true, duplicate: true });

    return json(200, {
      received: true,
      applied: Boolean(applied?.paid || applied?.status),
      status: applied?.status || null,
      duplicatePaid: Boolean(applied?.duplicatePaid),
    });
  } catch (error) {
    console.error('youpi-webhook', error);
    return json(Number.isInteger(error?.status) ? error.status : 500, {
      error: error.message || 'YouPI webhook processing failed.',
    });
  }
};
