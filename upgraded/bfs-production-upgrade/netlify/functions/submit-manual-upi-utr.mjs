import { createHash } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { originAllowed, json, parseJson, badRequest, methodNotAllowed } from './shared/http.mjs';
import { isValidManualUpiUtr, normalizeManualUpiUtr, manualUpiUtrLockId } from './shared/manual-upi.mjs';

async function publicRateLimit(request, orderId) {
  const ip = request.headers.get('x-nf-client-connection-ip') ||
    String(request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
  const key = createHash('sha256').update(ip + ':' + orderId).digest('hex');
  const ref = db.collection('publicPaymentRateLimits').doc(key);
  const now = Date.now();
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const data = snap.exists ? snap.data() : {};
    const active = Number(data.windowStartMs || 0) + 10 * 60 * 1000 > now;
    const count = active ? Number(data.count || 0) : 0;
    if (count >= 5) throw Object.assign(new Error('Too many attempts. Please wait before trying again.'), { status: 429 });
    tx.set(ref, {
      count: count + 1,
      windowStartMs: active ? data.windowStartMs : now,
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
}

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    if (!originAllowed(request) || !request.headers.get('origin')) {
      return json(403, { error: 'This payment request origin is not allowed.' });
    }
    const body = await parseJson(request);
    const orderId = String(body?.orderId || '');
    const utr = normalizeManualUpiUtr(body?.utr);
    if (!/^bfsupi_[a-f0-9]{32}$/.test(orderId)) return badRequest('Invalid payment link.');
    if (!isValidManualUpiUtr(utr)) return badRequest('Enter a valid UPI transaction reference / UTR.');
    await publicRateLimit(request, orderId);

    const paymentRef = db.collection('payments').doc(orderId);
    const initialSnap = await paymentRef.get();
    if (!initialSnap.exists || initialSnap.data().provider !== 'manual_upi') {
      return json(404, { error: 'Payment link not found.' });
    }
    const initial = initialSnap.data();
    const targetRef = initial.targetType === 'application'
      ? db.collection('agentApplications').doc(String(initial.applicationId || initial.targetId))
      : initial.targetType === 'lead'
        ? db.collection('leads').doc(String(initial.leadId || initial.targetId))
        : null;
    if (!targetRef) return badRequest('Invalid payment target.');
    const utrRef = db.collection('manualUpiUtrLocks').doc(manualUpiUtrLockId(utr));
    const notificationRef = db.collection('notifications').doc('manual-upi-submitted-' + orderId);

    const result = await db.runTransaction(async tx => {
      const [paymentSnap, utrSnap, noticeSnap, targetSnap] = await Promise.all([
        tx.get(paymentRef), tx.get(utrRef), tx.get(notificationRef), tx.get(targetRef),
      ]);
      if (!paymentSnap.exists || paymentSnap.data().provider !== 'manual_upi') {
        throw Object.assign(new Error('Payment link not found.'), { status: 404 });
      }
      const payment = paymentSnap.data();
      if (!targetSnap.exists) throw Object.assign(new Error('The payment target no longer exists.'), { status: 404 });
      if (Number(payment.expiresAtMs || 0) && Number(payment.expiresAtMs) < Date.now()) {
        throw Object.assign(new Error('This payment link has expired. Ask BFS for a new link.'), { status: 410 });
      }
      const isCorrection = payment.status === 'PENDING_REVIEW';
      if (isCorrection && String(payment.upiUtr || '') === utr) return { alreadySubmitted: true };
      if (!['PENDING', 'PENDING_REVIEW'].includes(String(payment.status || ''))) {
        throw Object.assign(new Error('This payment is not awaiting a UTR submission.'), { status: 409 });
      }
      const submissionCount = Number(payment.utrSubmissionCount || 0);
      if (isCorrection && submissionCount >= 3) {
        throw Object.assign(new Error('The maximum number of UTR corrections has been reached. Contact BFS support to update the reference.'), { status: 429 });
      }
      if (utrSnap.exists && utrSnap.data().orderId !== orderId) {
        throw Object.assign(new Error('This UTR has already been submitted against another payment.'), { status: 409 });
      }

      // Do not globally reserve a customer-submitted UTR until the System Owner
      // has independently matched it against the receiving bank statement.
      tx.update(paymentRef, {
        status: 'PENDING_REVIEW',
        upiUtr: utr,
        utrSubmittedAt: FieldValue.serverTimestamp(),
        utrSubmissionCount: submissionCount + 1,
        updatedAt: FieldValue.serverTimestamp(),
      });
      if (payment.targetType === 'application') {
        tx.update(targetRef, {
          manualUpiPayment: {
            ...(targetSnap.data().manualUpiPayment || {}),
            orderId,
            status: 'PENDING_REVIEW',
            utrSubmittedAt: FieldValue.serverTimestamp(),
          },
          updatedAt: FieldValue.serverTimestamp(),
        });
      } else {
        tx.update(targetRef, {
          externalPayment: {
            ...(targetSnap.data().externalPayment || {}),
            orderId,
            provider: 'manual_upi',
            status: 'PENDING_REVIEW',
            upiUtrSubmitted: true,
          },
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
      const notificationData = {
        recipientRole: 'admin',
        recipientUid: null,
        title: isCorrection ? 'Manual UPI reference corrected — verification required' : 'Manual UPI payment submitted for verification',
        message: 'A customer ' + (isCorrection ? 'updated' : 'submitted') + ' UTR ' + utr + ' for payment ' + orderId +
          '. Match the amount and latest UTR against the receiving bank statement before confirming payment.',
        paymentOrderId: orderId,
        applicationId: payment.applicationId || null,
        leadId: payment.leadId || null,
        updatedAt: FieldValue.serverTimestamp(),
        read: false,
      };
      if (!noticeSnap.exists) {
        tx.create(notificationRef, { ...notificationData, createdAt: FieldValue.serverTimestamp() });
      } else {
        tx.update(notificationRef, notificationData);
      }
      return { submitted: true, corrected: isCorrection };
    });

    return json(200, {
      ok: true,
      status: 'PENDING_REVIEW',
      message: result.alreadySubmitted
        ? 'This UTR is already awaiting bank verification.'
        : result.corrected
          ? 'Your UTR was updated. Payment remains pending until BFS verifies the latest reference.'
          : 'Your UTR has been submitted. Payment remains pending until BFS verifies the bank credit.',
    });
  } catch (error) {
    console.error('submit-manual-upi-utr', error);
    return json(Number.isInteger(error?.status) ? error.status : 500, { error: error.message || 'Could not submit the UTR.' });
  }
};
