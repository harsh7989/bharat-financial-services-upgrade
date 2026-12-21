import { requireUser, errorStatus } from './shared/auth.mjs';
import { db } from './shared/admin.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { json, parseJson, badRequest, methodNotAllowed } from './shared/http.mjs';
import { getPhonePeOrderStatus } from './shared/phonepe.mjs';
import { reconcilePhonePePayment } from './shared/phonepe-reconciliation.mjs';

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const user = await requireUser(request, ['applicant']);
    await rateLimit(user, 'verify-phonepe-order', 12, 10 * 60 * 1000);
    const body = await parseJson(request);
    const orderId = String(body?.orderId || new URL(request.url).searchParams.get('order_id') || '');
    if (!/^bfspp_[a-f0-9]{32}$/.test(orderId)) return badRequest('Invalid PhonePe order ID.');

    const paymentSnap = await db.collection('payments').doc(orderId).get();
    if (!paymentSnap.exists || paymentSnap.data().provider !== 'phonepe' ||
        paymentSnap.data().uid !== user.uid || !paymentSnap.data().applicationId) {
      return badRequest('PhonePe payment record not found.', 404);
    }

    const providerStatus = await getPhonePeOrderStatus(orderId);
    const result = await reconcilePhonePePayment({ merchantOrderId: orderId, status: providerStatus });
    const state = String(providerStatus?.state || 'UNKNOWN').toUpperCase();
    if (!result.paid && ['FAILED', 'EXPIRED', 'CANCELLED'].includes(state)) {
      const paymentRef = db.collection('payments').doc(orderId);
      await paymentRef.set({
        status: state === 'FAILED' ? 'FAILED' : 'EXPIRED',
        providerOrderStatus: state,
        providerTerminalAt: (await import('./shared/admin.mjs')).FieldValue.serverTimestamp(),
        updatedAt: (await import('./shared/admin.mjs')).FieldValue.serverTimestamp(),
      }, { merge: true });
      const lockRef = db.collection('paymentOrderLocks').doc(String(paymentSnap.data().applicationId));
      await lockRef.set({ status: 'expired', updatedAt: (await import('./shared/admin.mjs')).FieldValue.serverTimestamp() }, { merge: true });
    }
    return json(200, {
      paid: Boolean(result.paid),
      status: result.status || null,
      providerStatus: String(providerStatus?.state || 'UNKNOWN').toUpperCase(),
      ...(result.duplicatePaid ? { duplicatePaid: true } : {}),
    });
  } catch (error) {
    console.error('verify-phonepe-order', error);
    return json(errorStatus(error), { error: error.message || 'Could not verify PhonePe payment.' });
  }
};
