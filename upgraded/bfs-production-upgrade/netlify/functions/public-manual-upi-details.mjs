import { db, FieldValue } from './shared/admin.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';

export default async request => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const orderId = String(new URL(request.url).searchParams.get('orderId') || '');
    if (!/^bfsupi_[a-f0-9]{32}$/.test(orderId)) return json(400, { error: 'Invalid payment link.' });
    const paymentRef = db.collection('payments').doc(orderId);
    const snap = await paymentRef.get();
    if (!snap.exists || snap.data().provider !== 'manual_upi') {
      return json(404, { error: 'Payment link not found or expired.' });
    }

    let payment = snap.data();
    const expiredPending = payment.status === 'PENDING' &&
      Number(payment.expiresAtMs || 0) > 0 &&
      Number(payment.expiresAtMs) <= Date.now();

    if (expiredPending) {
      const targetRef = payment.targetType === 'application'
        ? db.collection('agentApplications').doc(String(payment.applicationId || payment.targetId))
        : payment.targetType === 'lead'
          ? db.collection('leads').doc(String(payment.leadId || payment.targetId))
          : null;
      const lockRef = payment.targetType === 'application'
        ? db.collection('paymentOrderLocks').doc(String(payment.applicationId || payment.targetId))
        : null;

      await db.runTransaction(async tx => {
        const [freshPayment, targetSnap, lockSnap] = await Promise.all([
          tx.get(paymentRef),
          targetRef ? tx.get(targetRef) : Promise.resolve(null),
          lockRef ? tx.get(lockRef) : Promise.resolve(null),
        ]);
        if (!freshPayment.exists || freshPayment.data().provider !== 'manual_upi') return;
        const fresh = freshPayment.data();
        if (fresh.status !== 'PENDING' ||
            !Number(fresh.expiresAtMs || 0) ||
            Number(fresh.expiresAtMs) > Date.now()) return;

        tx.update(paymentRef, {
          status: 'EXPIRED',
          expiredAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });

        if (targetRef && targetSnap?.exists) {
          const target = targetSnap.data();
          if (payment.targetType === 'application' &&
              target.manualUpiPayment?.orderId === orderId) {
            tx.update(targetRef, {
              manualUpiPayment: { ...target.manualUpiPayment, status: 'EXPIRED' },
              updatedAt: FieldValue.serverTimestamp(),
            });
          } else if (payment.targetType === 'lead' &&
              target.externalPayment?.orderId === orderId) {
            tx.update(targetRef, {
              externalPayment: {
                ...target.externalPayment,
                status: 'EXPIRED',
                linkStatus: 'EXPIRED',
              },
              updatedAt: FieldValue.serverTimestamp(),
            });
          }
        }

        if (lockRef && lockSnap?.exists && lockSnap.data().orderId === orderId) {
          tx.update(lockRef, { status: 'expired', updatedAt: FieldValue.serverTimestamp() });
        }
      });

      const refreshed = await paymentRef.get();
      if (refreshed.exists) payment = refreshed.data();
    }

    const status = String(payment.status || 'PENDING');
    if (['REJECTED', 'EXPIRED', 'CANCELLED'].includes(status)) {
      return json(200, {
        orderId,
        status,
        message: 'This payment link is no longer active. Contact Bharat Financial Services for a new link.',
      });
    }

    return json(200, {
      orderId,
      amount: Number(payment.amount || 0),
      currency: 'INR',
      status,
      payeeName: String(payment.upiPayeeName || process.env.BFS_UPI_NAME || 'Bharat Financial Services'),
      upiVpa: String(payment.upiVpa || ''),
      upiUri: String(payment.upiUri || ''),
      reference: orderId,
      expiresAt: Number(payment.expiresAtMs || 0) || null,
      utrSubmitted: status === 'PENDING_REVIEW',
    });
  } catch (error) {
    console.error('public-manual-upi-details', error);
    return json(500, { error: 'Could not load this payment link.' });
  }
};
