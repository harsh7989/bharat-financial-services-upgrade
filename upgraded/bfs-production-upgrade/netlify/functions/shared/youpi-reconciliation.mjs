import { db, FieldValue } from './admin.mjs';
import { normalizeYoupiLifecycleEvent, youpiEventIsReconciled } from './youpi.mjs';

const PAID_APPLICATION_STATUSES = new Set([
  'manual_verification_pending',
  'additional_information_requested',
  'payment_completed',
  'approved',
]);

function duplicateNoticeId(orderId) {
  return 'youpi-duplicate-' + String(orderId);
}

export async function applyYoupiEvent(payload) {
  const orderId = String(payload?.orderId || '');
  const paymentRef = db.collection('payments').doc(orderId);
  const paymentSnap = await paymentRef.get();
  if (!paymentSnap.exists) return { ignored: true, reason: 'payment_not_found' };

  const initial = paymentSnap.data();
  if (initial.provider !== 'youpi') return { ignored: true, reason: 'provider_mismatch' };
  const targetType = String(initial.targetType || (initial.applicationId ? 'application' : initial.leadId ? 'lead' : ''));
  const targetId = String(initial.targetId || initial.applicationId || initial.leadId || '');
  if (!['application', 'lead'].includes(targetType) || !targetId) {
    return { ignored: true, reason: 'invalid_payment_target' };
  }

  const eventType = normalizeYoupiLifecycleEvent(payload);
  if (eventType === 'UNKNOWN') return { ignored: true, reason: 'unsupported_event' };

  if (eventType === 'RECONCILED' &&
      !youpiEventIsReconciled(payload, orderId, initial.youpiPaymentId, Number(initial.amountPaise))) {
    throw Object.assign(new Error('YouPI reconciliation event did not match the BFS order, payment ID, currency and exact amount.'), { status: 409 });
  }

  const targetRef = targetType === 'application'
    ? db.collection('agentApplications').doc(targetId)
    : db.collection('leads').doc(targetId);
  const lockRef = targetType === 'application'
    ? db.collection('paymentOrderLocks').doc(targetId)
    : null;

  return db.runTransaction(async tx => {
    const [freshPaymentSnap, targetSnap, lockSnap] = await Promise.all([
      tx.get(paymentRef),
      tx.get(targetRef),
      lockRef ? tx.get(lockRef) : Promise.resolve(null),
    ]);
    if (!freshPaymentSnap.exists || !targetSnap.exists) {
      return { ignored: true, reason: 'target_missing' };
    }

    const payment = freshPaymentSnap.data();
    const target = targetSnap.data();
    if (payment.provider !== 'youpi' || String(payment.orderId || orderId) !== orderId ||
        Number(payment.amountPaise) !== Number(initial.amountPaise) ||
        (payment.youpiPaymentId && String(payment.youpiPaymentId) !== String(payload.paymentId || payment.youpiPaymentId))) {
      throw Object.assign(new Error('YouPI payment record no longer matches this event.'), { status: 409 });
    }

    if (['RECONCILED', 'DUPLICATE_PAID'].includes(String(payment.status || ''))) {
      return { paid: payment.status === 'RECONCILED', duplicatePaid: payment.status === 'DUPLICATE_PAID', alreadyFinal: true, status: payment.status };
    }

    const eventCommon = {
      youpiStatus: eventType,
      youpiDeliveryUpdatedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    };

    if (eventType !== 'RECONCILED') {
      const status = eventType;
      tx.update(paymentRef, {
        status,
        ...eventCommon,
        ...(payload.utr ? { upiUtr: String(payload.utr).slice(0, 40) } : {}),
      });
      if (targetType === 'application' && String(target.currentOrderId || '') === orderId) {
        tx.update(targetRef, {
          youpiPayment: {
            ...(target.youpiPayment || {}),
            orderId,
            status,
            updatedAt: FieldValue.serverTimestamp(),
          },
          updatedAt: FieldValue.serverTimestamp(),
        });
      } else if (targetType === 'lead' && String(target.externalPayment?.orderId || '') === orderId) {
        tx.update(targetRef, {
          externalPayment: {
            ...(target.externalPayment || {}),
            provider: 'youpi',
            orderId,
            status,
            linkStatus: status === 'FAILED' || status === 'EXPIRED' || status === 'CANCELLED' ? status : 'ACTIVE',
            youpiStatus: status,
            updatedAt: FieldValue.serverTimestamp(),
          },
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
      if (eventType === 'MANUAL_REVIEW') {
        const noticeRef = db.collection('notifications').doc('youpi-review-' + orderId);
        const noticeSnap = await tx.get(noticeRef);
        if (!noticeSnap.exists) tx.create(noticeRef, {
          recipientRole: 'admin',
          recipientUid: null,
          title: 'YouPI payment requires review',
          message: 'YouPI flagged payment ' + orderId + '. Do not confirm it until the receiving-bank statement is reconciled.',
          paymentOrderId: orderId,
          applicationId: targetType === 'application' ? targetId : null,
          leadId: targetType === 'lead' ? targetId : null,
          createdAt: FieldValue.serverTimestamp(),
          read: false,
        });
      }
      return { paid: false, status };
    }

    const targetIsStillCurrent = targetType === 'application'
      ? String(target.currentOrderId || '') === orderId && target.uid === payment.uid &&
        (target.status === 'payment_pending' || PAID_APPLICATION_STATUSES.has(String(target.status || '')))
      : String(target.externalPayment?.orderId || '') === orderId &&
        target.externalPayment?.provider === 'youpi' &&
        ['PENDING', 'OBSERVED_SUCCESS', 'MANUAL_REVIEW', 'RECONCILED'].includes(String(target.externalPayment?.status || '').toUpperCase());

    if (!targetIsStillCurrent || target.status === 'rejected') {
      tx.update(paymentRef, {
        status: 'DUPLICATE_PAID',
        ...eventCommon,
        youpiStatus: 'RECONCILED',
        settlementState: 'RECONCILED',
        duplicatePaidAt: FieldValue.serverTimestamp(),
        upiUtr: String(payload.utr || '').slice(0, 40) || null,
      });
      if (!lockSnap || lockSnap.exists) {
        if (lockRef && lockSnap?.exists) tx.update(lockRef, { status: 'duplicate_paid', updatedAt: FieldValue.serverTimestamp() });
      }
      const noticeRef = db.collection('notifications').doc(duplicateNoticeId(orderId));
      const noticeSnap = await tx.get(noticeRef);
      if (!noticeSnap.exists) tx.create(noticeRef, {
        recipientRole: 'admin',
        recipientUid: null,
        title: 'Late or duplicate YouPI payment: refund review required',
        message: 'YouPI reconciled payment ' + orderId + ' for a record that is no longer awaiting this payment. Check the receiving account and review whether a refund is needed.',
        paymentOrderId: orderId,
        applicationId: targetType === 'application' ? targetId : null,
        leadId: targetType === 'lead' ? targetId : null,
        createdAt: FieldValue.serverTimestamp(),
        read: false,
      });
      return { paid: true, duplicatePaid: true, status: 'DUPLICATE_PAID' };
    }

    tx.update(paymentRef, {
      status: 'RECONCILED',
      ...eventCommon,
      youpiStatus: 'RECONCILED',
      settlementState: 'RECONCILED',
      upiUtr: String(payload.utr || '').slice(0, 40) || null,
      receivedAmountPaise: Number(payload.amountPaise),
      verifiedAt: FieldValue.serverTimestamp(),
    });

    if (targetType === 'application') {
      if (lockRef && lockSnap?.exists) tx.update(lockRef, { status: 'paid', updatedAt: FieldValue.serverTimestamp() });
      tx.update(targetRef, {
        status: 'manual_verification_pending',
        currentOrderId: orderId,
        paymentOrderId: orderId,
        paymentProvider: 'youpi',
        youpiPayment: {
          ...(target.youpiPayment || {}),
          orderId,
          status: 'RECONCILED',
          paymentId: payment.youpiPaymentId || payload.paymentId,
          utr: String(payload.utr || '').slice(0, 40) || null,
          reconciledAt: FieldValue.serverTimestamp(),
        },
        automaticVerification: {
          ...(target.automaticVerification || {}),
          paymentVerified: true,
          paymentProvider: 'youpi',
          checkedAt: FieldValue.serverTimestamp(),
        },
        updatedAt: FieldValue.serverTimestamp(),
      });
      const applicantNotice = db.collection('notifications').doc('youpi-applicant-' + orderId);
      const applicantSnap = await tx.get(applicantNotice);
      if (!applicantSnap.exists) tx.create(applicantNotice, {
        recipientUid: payment.uid,
        title: 'Registration payment reconciled',
        message: 'Your UPI payment has been matched to the receiving-bank statement. Your application is awaiting BFS review.',
        applicationId: targetId,
        createdAt: FieldValue.serverTimestamp(),
        read: false,
      });
    } else {
      tx.update(targetRef, {
        externalPayment: {
          ...(target.externalPayment || {}),
          provider: 'youpi',
          orderId,
          status: 'PAID',
          linkStatus: 'PAID',
          amountPaid: Number(payment.amount),
          expectedAmount: Number(payment.amount),
          amountComparison: 'MATCHED',
          paymentUrl: payment.checkoutUrl || target.externalPayment?.paymentUrl || '',
          youpiPaymentId: payment.youpiPaymentId || payload.paymentId,
          youpiStatus: 'RECONCILED',
          upiUtr: String(payload.utr || '').slice(0, 40) || null,
          lastSyncedAt: FieldValue.serverTimestamp(),
          verifiedAt: FieldValue.serverTimestamp(),
        },
        updatedAt: FieldValue.serverTimestamp(),
      });
      const noticeRef = db.collection('notifications').doc('youpi-lead-paid-' + orderId);
      const noticeSnap = await tx.get(noticeRef);
      if (!noticeSnap.exists) tx.create(noticeRef, {
        recipientRole: 'admin',
        recipientUid: null,
        title: 'YouPI customer payment reconciled',
        message: 'Lead ' + targetId + ' has a UPI payment reconciled against the receiving-bank statement.',
        leadId: targetId,
        paymentOrderId: orderId,
        createdAt: FieldValue.serverTimestamp(),
        read: false,
      });
    }

    return { paid: true, status: 'RECONCILED' };
  });
}
