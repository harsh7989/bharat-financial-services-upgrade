import { createHash } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';
import { getYoupiPayment } from './shared/youpi.mjs';
import { applyYoupiEvent } from './shared/youpi-reconciliation.mjs';

async function rateLimit(request, orderId) {
  const ip = request.headers.get('x-nf-client-connection-ip') ||
    String(request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
  const key = createHash('sha256').update(ip + ':' + orderId).digest('hex');
  const ref = db.collection('publicPaymentRateLimits').doc('youpi-' + key);
  const now = Date.now();
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const data = snap.exists ? snap.data() : {};
    const active = Number(data.windowStartMs || 0) + 10 * 60 * 1000 > now;
    const count = active ? Number(data.count || 0) : 0;
    if (count >= 20) throw Object.assign(new Error('Too many status checks. Please wait before trying again.'), { status: 429 });
    tx.set(ref, {
      count: count + 1,
      windowStartMs: active ? data.windowStartMs : now,
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
}

export default async request => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const orderId = String(new URL(request.url).searchParams.get('orderId') || '');
    if (!/^bfsyp_[a-f0-9]{32}$/.test(orderId)) return json(400, { error: 'Invalid payment reference.' });
    await rateLimit(request, orderId);
    const paymentRef = db.collection('payments').doc(orderId);
    const paymentSnap = await paymentRef.get();
    if (!paymentSnap.exists || paymentSnap.data().provider !== 'youpi') {
      return json(404, { error: 'Payment reference not found.' });
    }

    const payment = paymentSnap.data();
    if (payment.youpiPaymentId && !['RECONCILED', 'DUPLICATE_PAID', 'FAILED', 'EXPIRED', 'CANCELLED'].includes(String(payment.status || ''))) {
      const status = await getYoupiPayment(payment.youpiPaymentId);
      if (String(status.orderId || '') === orderId &&
          String(status.paymentId || payment.youpiPaymentId) === String(payment.youpiPaymentId)) {
        await applyYoupiEvent({
          ...status,
          orderId,
          paymentId: status.paymentId || payment.youpiPaymentId,
          event: status.event || status.status,
        });
      }
    }

    const fresh = await paymentRef.get();
    const latest = fresh.exists ? fresh.data() : payment;
    return json(200, {
      orderId,
      amount: Number(latest.amount || 0),
      currency: latest.currency || 'INR',
      status: String(latest.status || 'PENDING'),
      message: latest.status === 'RECONCILED'
        ? 'Payment reconciled against the receiving-bank statement.'
        : latest.status === 'OBSERVED_SUCCESS'
          ? 'Payment notification observed. Final statement reconciliation is still pending; do not pay again.'
          : latest.status === 'MANUAL_REVIEW'
            ? 'Payment requires additional review. Do not pay again; contact BFS support.'
            : 'Payment has not yet been reconciled. You can refresh this page or contact BFS support.',
    });
  } catch (error) {
    console.error('public-youpi-status', error);
    return json(Number.isInteger(error?.status) ? error.status : 500, {
      error: error.message || 'Could not load payment status.',
    });
  }
};
