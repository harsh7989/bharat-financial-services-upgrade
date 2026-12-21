import { db } from './shared/admin.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';
import { isValidPhonePeWebhookAuthorization, getPhonePeOrderStatus } from './shared/phonepe.mjs';
import { reconcilePhonePePayment } from './shared/phonepe-reconciliation.mjs';

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const raw = await request.text();
    const authorization = request.headers.get('authorization') || '';
    if (!isValidPhonePeWebhookAuthorization(authorization)) {
      return json(401, { error: 'Invalid PhonePe webhook authorization.' });
    }

    let event;
    try { event = JSON.parse(raw); }
    catch { return json(400, { error: 'Invalid PhonePe webhook JSON.' }); }

    const eventType = String(event?.event || event?.type || '').toLowerCase();
    const payload = event?.payload || event?.data || {};
    if (!eventType.includes('completed') && !eventType.includes('success')) {
      return json(200, { received: true, ignored: true, reason: 'non_success_event' });
    }

    let merchantOrderId = String(
      payload.merchantOrderId ||
      payload.originalMerchantOrderId ||
      payload.orderId ||
      ''
    );
    if (!/^bfspp_[a-f0-9]{32}$/.test(merchantOrderId)) {
      // PhonePe SDK callback examples expose payload.orderId. If that is the
      // provider's order ID rather than our merchant order ID, resolve it to
      // the unique BFS payment record before doing any status lookup.
      const providerOrderId = String(payload.orderId || '');
      if (!providerOrderId || providerOrderId.length > 128) {
        return json(200, { received: true, ignored: true, reason: 'unknown_order' });
      }
      const matches = await db.collection('payments')
        .where('phonepeOrderId', '==', providerOrderId)
        .limit(2)
        .get();
      const matching = matches.docs.filter(doc => doc.data().provider === 'phonepe');
      if (matching.length !== 1) {
        return json(200, { received: true, ignored: true, reason: 'provider_order_not_uniquely_mapped' });
      }
      merchantOrderId = matching[0].id;
    }
    if (!/^bfspp_[a-f0-9]{32}$/.test(merchantOrderId)) {
      return json(200, { received: true, ignored: true, reason: 'unknown_order' });
    }

    // Never trust the callback body as proof of payment: query PhonePe's
    // authoritative order-status endpoint and compare the exact paise amount.
    const status = await getPhonePeOrderStatus(merchantOrderId);
    const result = await reconcilePhonePePayment({ merchantOrderId, status });
    return json(200, {
      received: true,
      verified: Boolean(result.paid),
      ...(result.duplicatePaid ? { duplicatePaid: true } : {}),
      providerStatus: String(status?.state || 'UNKNOWN').toUpperCase(),
    });
  } catch (error) {
    console.error('phonepe-webhook', error);
    return json(500, { error: 'PhonePe webhook processing failed.' });
  }
};
