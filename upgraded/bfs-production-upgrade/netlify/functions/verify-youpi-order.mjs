import { db } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { json, parseJson, badRequest, methodNotAllowed } from './shared/http.mjs';
import { getYoupiPayment } from './shared/youpi.mjs';
import { applyYoupiEvent } from './shared/youpi-reconciliation.mjs';

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const user = await requireUser(request, ['applicant']);
    await rateLimit(user, 'verify-youpi-order', 12, 10 * 60 * 1000);
    const body = await parseJson(request);
    const orderId = String(body?.orderId || '');
    if (!/^bfsyp_[a-f0-9]{32}$/.test(orderId)) return badRequest('Invalid YouPI order ID.');

    const paymentSnap = await db.collection('payments').doc(orderId).get();
    if (!paymentSnap.exists || paymentSnap.data().provider !== 'youpi' ||
        paymentSnap.data().uid !== user.uid || !paymentSnap.data().applicationId) {
      return badRequest('YouPI payment record not found.', 404);
    }

    const payment = paymentSnap.data();
    if (!payment.youpiPaymentId) return badRequest('YouPI payment session is still being created.', 409);
    const status = await getYoupiPayment(payment.youpiPaymentId);
    if (String(status.orderId || '') !== orderId ||
        String(status.paymentId || payment.youpiPaymentId) !== String(payment.youpiPaymentId)) {
      throw Object.assign(new Error('YouPI status did not match the BFS order.'), { status: 409 });
    }
    const applied = await applyYoupiEvent({
      ...status,
      orderId,
      paymentId: status.paymentId || payment.youpiPaymentId,
      event: status.event || status.status,
    });
    return json(200, { status: applied.status || status.event || status.status || 'PENDING', paid: Boolean(applied.paid) });
  } catch (error) {
    console.error('verify-youpi-order', error);
    return json(errorStatus(error), { error: error.message || 'Could not verify YouPI payment status.' });
  }
};
