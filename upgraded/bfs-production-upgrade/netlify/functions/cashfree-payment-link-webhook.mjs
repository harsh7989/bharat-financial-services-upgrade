import { createHmac, timingSafeEqual, createHash } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';
import { reconcileCashfreePaymentLink } from './shared/cashfree-payment-links.mjs';

function validSignature(raw, timestamp, received, secret) {
  const expected = createHmac('sha256', secret).update(timestamp + raw).digest('base64');
  const a = Buffer.from(expected);
  const b = Buffer.from(received || '');
  return a.length === b.length && timingSafeEqual(a, b);
}

export default async (request) => {
  if (request.method !== 'POST') return methodNotAllowed('POST');

  try {
    const raw = await request.text();
    const timestamp = request.headers.get('x-webhook-timestamp') || '';
    const signature = request.headers.get('x-webhook-signature') || '';
    const secret = process.env.CASHFREE_CLIENT_SECRET;

    if (!secret || !timestamp || !signature || !validSignature(raw, timestamp, signature, secret)) {
      return json(401, { error: 'Invalid Cashfree webhook signature.' });
    }

    let event;
    try {
      event = JSON.parse(raw);
    } catch {
      return json(400, { error: 'Invalid webhook JSON.' });
    }

    if (event?.type !== 'PAYMENT_LINK_EVENT') {
      return json(200, { received: true, ignored: true, reason: 'unsupported_event' });
    }

    // Cashfree's Payment Link event keeps link fields flat under data.
    const data = event.data || {};
    const linkId = String(data.link_id || '');
    if (!/^[A-Za-z0-9_-]{1,50}$/.test(linkId)) {
      return json(400, { error: 'Payment-link event has an invalid Link ID.' });
    }

    const eventKey = createHash('sha256')
      .update(String(data.cf_link_id || linkId) + ':' +
        String(data.link_status || '') + ':' +
        String(data.link_amount_paid || ''))
      .digest('hex');
    const eventRef = db.collection('cashfreePaymentLinkWebhookEvents').doc(eventKey);
    const seen = await eventRef.get();
    if (seen.exists) return json(200, { received: true, duplicate: true });

    const mappingRef = db.collection('externalPaymentLinks').doc(linkId);
    const mappingSnap = await mappingRef.get();
    if (!mappingSnap.exists) {
      // The admin may attach the link after the first payment. The next manual
      // sync reads the authoritative Cashfree API state.
      return json(200, { received: true, ignored: true, reason: 'link_not_attached' });
    }

    const mapping = mappingSnap.data();
    try {
      const result = await reconcileCashfreePaymentLink({
        linkId,
        targetType: mapping.targetType,
        targetId: mapping.targetId,
        expectedAmount: Number(mapping.expectedAmount),
        allowCreate: false,
        eventKey,
      });
      return json(200, {
        received: true,
        reconciled: !result.ignored,
        duplicate: Boolean(result.duplicateEvent),
        status: result.status || null,
      });
    } catch (error) {
      const status = Number(error?.status || 500);
      if (status >= 400 && status < 500) {
        const message = String(error?.message || 'Cashfree link requires admin review.').slice(0, 300);
        await mappingRef.set({
          lastWebhookError: message,
          lastWebhookErrorAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
        await db.collection('notifications').doc('cashfree-link-webhook-' + eventKey).set({
          recipientRole: 'admin',
          recipientUid: null,
          title: 'Cashfree payment-link needs review',
          message: 'Link ' + linkId + ' could not be reconciled automatically: ' + message,
          linkId,
          targetType: mapping.targetType,
          targetId: mapping.targetId,
          createdAt: FieldValue.serverTimestamp(),
          read: false,
        }, { merge: true });
        // A signed but inconsistent event should not be retried indefinitely.
        // The admin can inspect the alert and use Sync now after resolving it.
        return json(200, { received: true, reviewRequired: true });
      }
      throw error;
    }
  } catch (error) {
    console.error('cashfree-payment-link-webhook', error);
    return json(500, { error: 'Payment-link webhook processing failed.' });
  }
};
