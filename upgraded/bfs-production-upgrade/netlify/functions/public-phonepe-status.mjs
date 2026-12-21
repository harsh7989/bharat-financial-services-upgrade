import { createHash } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';
import { getPhonePeOrderStatus } from './shared/phonepe.mjs';
import { reconcilePhonePePayment } from './shared/phonepe-reconciliation.mjs';

async function publicRateLimit(request, orderId) {
  const ip = request.headers.get('x-nf-client-connection-ip') ||
    String(request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
  const key = createHash('sha256').update(ip + ':' + orderId).digest('hex');
  const ref = db.collection('publicPaymentRateLimits').doc('phonepe:' + key);
  const now = Date.now();
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const data = snap.exists ? snap.data() : {};
    const active = Number(data.windowStartMs || 0) + 60 * 1000 > now;
    const count = active ? Number(data.count || 0) : 0;
    if (count >= 12) throw Object.assign(new Error('Too many status checks. Please wait a moment.'), { status: 429 });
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
    if (!/^bfspp_[a-f0-9]{32}$/.test(orderId)) return json(400, { error: 'Invalid payment reference.' });
    await publicRateLimit(request, orderId);

    const paymentRef = db.collection('payments').doc(orderId);
    const snap = await paymentRef.get();
    if (!snap.exists || snap.data().provider !== 'phonepe' || snap.data().targetType !== 'lead') {
      return json(404, { error: 'PhonePe payment link was not found.' });
    }
    const payment = snap.data();
    const providerStatus = await getPhonePeOrderStatus(orderId);
    const result = await reconcilePhonePePayment({ merchantOrderId: orderId, status: providerStatus });
    const state = String(providerStatus?.state || 'UNKNOWN').toUpperCase();

    if (!result.paid && ['FAILED','EXPIRED','CANCELLED'].includes(state)) {
      const leadRef = db.collection('leads').doc(String(payment.leadId || payment.targetId));
      const lockRef = db.collection('leadPaymentOrderLocks').doc(String(payment.leadId || payment.targetId));
      await db.runTransaction(async tx => {
        const [freshPayment, leadSnap, lockSnap] = await Promise.all([
          tx.get(paymentRef), tx.get(leadRef), tx.get(lockRef),
        ]);
        if (!freshPayment.exists) return;
        if (freshPayment.data().status === 'SUCCESS') return;
        tx.update(paymentRef, {
          status: state === 'FAILED' ? 'FAILED' : 'EXPIRED',
          providerOrderStatus: state,
          providerTerminalAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
        if (leadSnap.exists && leadSnap.data().externalPayment?.orderId === orderId) {
          tx.update(leadRef, {
            externalPayment: {
              ...(leadSnap.data().externalPayment || {}),
              status: state === 'FAILED' ? 'FAILED' : 'EXPIRED',
              linkStatus: state === 'FAILED' ? 'FAILED' : 'EXPIRED',
              phonepeOrderStatus: state,
              lastSyncedAt: FieldValue.serverTimestamp(),
            },
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
        if (lockSnap.exists && lockSnap.data().orderId === orderId) {
          tx.update(lockRef, { status: 'expired', updatedAt: FieldValue.serverTimestamp() });
        }
      });
    }

    const latest = await paymentRef.get();
    const latestPayment = latest.exists ? latest.data() : payment;
    return json(200, {
      orderId,
      status: String(latestPayment.status || 'PENDING'),
      providerStatus: state,
      amount: Number(latestPayment.amount || 0),
      currency: 'INR',
      paid: latestPayment.status === 'SUCCESS',
      duplicatePaid: latestPayment.status === 'DUPLICATE_PAID',
    });
  } catch (error) {
    console.error('public-phonepe-status', error);
    return json(Number.isInteger(error?.status) ? error.status : 500, {
      error: error.message || 'Could not verify PhonePe payment status.',
    });
  }
};
