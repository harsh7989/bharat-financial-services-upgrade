import { db, FieldValue } from './admin.mjs';
import { phonePeStatusConfirmsPayment } from './phonepe.mjs';

const PAID_APPLICATION_STATUSES = new Set([
  'manual_verification_pending',
  'additional_information_requested',
  'payment_completed',
  'approved',
]);

const DUPLICATE_APPLICATION_STATUSES = new Set([
  ...PAID_APPLICATION_STATUSES,
  'rejected',
]);

function duplicateNotification({ merchantOrderId, payment, targetType, targetId, rejected = false }) {
  if (targetType === 'lead') {
    return db.collection('notifications').doc('phonepe-lead-duplicate-' + merchantOrderId);
  }
  return db.collection('notifications').doc('phonepe-duplicate-' + merchantOrderId);
}

export async function reconcilePhonePePayment({ merchantOrderId, status }) {
  const paymentRef = db.collection('payments').doc(String(merchantOrderId));
  const paymentSnap = await paymentRef.get();
  if (!paymentSnap.exists) return { ignored: true, reason: 'payment_not_found' };
  const payment = paymentSnap.data();
  const targetType = String(payment.targetType || (payment.applicationId ? 'application' : payment.leadId ? 'lead' : ''));
  const targetId = String(payment.targetId || payment.applicationId || payment.leadId || '');
  if (payment.provider !== 'phonepe' || !targetId || !['application', 'lead'].includes(targetType)) {
    return { ignored: true, reason: 'payment_provider_mismatch' };
  }
  if (targetType === 'application' && (!payment.applicationId || !payment.uid)) {
    return { ignored: true, reason: 'application_payment_missing_owner' };
  }

  if (!phonePeStatusConfirmsPayment(status, merchantOrderId, Number(payment.amountPaise))) {
    return {
      paid: false,
      providerStatus: String(status?.state || 'UNKNOWN').toUpperCase(),
    };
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
      return { ignored: true, reason: 'payment_target_not_found' };
    }
    const freshPayment = freshPaymentSnap.data();
    const target = targetSnap.data();
    if (
      freshPayment.provider !== 'phonepe' ||
      Number(freshPayment.amountPaise) !== Number(status.amount) ||
      (status.merchantOrderId && String(status.merchantOrderId) !== String(merchantOrderId))
    ) {
      throw new Error('PhonePe payment relationship or amount verification failed.');
    }

    if (freshPayment.status === 'SUCCESS') {
      return { paid: true, alreadyPaid: true, status: targetType === 'application' ? target.status : target.externalPayment?.status };
    }
    if (freshPayment.status === 'DUPLICATE_PAID') {
      return { paid: true, duplicatePaid: true };
    }

    if (targetType === 'lead') {
      const external = target.externalPayment || {};
      const paymentMatchesCurrentLeadLink =
        external.provider === 'phonepe' &&
        String(external.orderId || '') === String(merchantOrderId);
      if (!paymentMatchesCurrentLeadLink || ['REJECTED', 'CANCELLED', 'EXPIRED'].includes(String(external.status || '').toUpperCase())) {
        tx.update(paymentRef, {
          status: 'DUPLICATE_PAID',
          duplicatePaidAt: FieldValue.serverTimestamp(),
          providerOrderStatus: 'COMPLETED',
          phonepeOrderId: status.orderId || freshPayment.phonepeOrderId || null,
          updatedAt: FieldValue.serverTimestamp(),
        });
        tx.create(duplicateNotification({
          merchantOrderId, payment: freshPayment, targetType, targetId,
        }), {
          recipientRole: 'admin',
          recipientUid: null,
          title: 'Late or duplicate PhonePe customer payment: refund review needed',
          message: 'PhonePe confirmed payment for lead ' + targetId + ', but this PhonePe link is no longer the active payment request. Order ' +
            merchantOrderId + ' received ₹' + Number(freshPayment.amount).toLocaleString('en-IN') +
            '. Verify the bank/provider records and review any required refund.',
          leadId: targetId,
          paymentOrderId: merchantOrderId,
          createdAt: FieldValue.serverTimestamp(),
          read: false,
        });
        return { paid: true, duplicatePaid: true, leadId: targetId };
      }

      if (String(external.status || '').toUpperCase() === 'PAID') {
        tx.update(paymentRef, {
          status: 'SUCCESS',
          providerOrderStatus: 'COMPLETED',
          phonepeOrderId: status.orderId || freshPayment.phonepeOrderId || null,
          verifiedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
        return { paid: true, alreadyPaid: true, leadId: targetId };
      }

      if (!['PENDING', 'PENDING_REVIEW', 'PARTIAL'].includes(String(external.status || '').toUpperCase())) {
        throw new Error('The customer lead is no longer awaiting a PhonePe payment.');
      }

      tx.update(paymentRef, {
        status: 'SUCCESS',
        providerOrderStatus: 'COMPLETED',
        phonepeOrderId: status.orderId || freshPayment.phonepeOrderId || null,
        phonepePaymentDetails: Array.isArray(status.paymentDetails)
          ? status.paymentDetails.slice(0, 5).map(item => ({
              transactionId: item.transactionId || null,
              paymentMode: item.paymentMode || null,
              state: item.state || null,
              amount: Number(item.amount || 0),
            }))
          : [],
        verifiedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.update(targetRef, {
        externalPayment: {
          ...external,
          provider: 'phonepe',
          orderId: merchantOrderId,
          status: 'PAID',
          linkStatus: 'PAID',
          amountPaid: Number(freshPayment.amount),
          amountComparison: 'MATCHED',
          phonepeOrderId: status.orderId || freshPayment.phonepeOrderId || null,
          providerOrderStatus: 'COMPLETED',
          verifiedAt: FieldValue.serverTimestamp(),
          lastSyncedAt: FieldValue.serverTimestamp(),
        },
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.create(db.collection('notifications').doc('phonepe-lead-paid-' + merchantOrderId), {
        recipientRole: 'admin',
        recipientUid: null,
        title: 'PhonePe customer payment confirmed',
        message: 'Lead ' + targetId + ' received a verified PhonePe payment of ₹' +
          Number(freshPayment.amount).toLocaleString('en-IN') + '.',
        leadId: targetId,
        paymentOrderId: merchantOrderId,
        createdAt: FieldValue.serverTimestamp(),
        read: false,
      });
      return { paid: true, leadId: targetId, status: 'PAID' };
    }

    if (target.uid !== freshPayment.uid) {
      throw new Error('PhonePe application owner verification failed.');
    }
    const app = target;
    if (String(app.status || '') === 'rejected' ||
        (PAID_APPLICATION_STATUSES.has(String(app.status || '')) &&
          String(app.paymentOrderId || app.currentOrderId || '') !== String(merchantOrderId))) {
      tx.update(paymentRef, {
        status: 'DUPLICATE_PAID',
        duplicatePaidAt: FieldValue.serverTimestamp(),
        providerOrderStatus: 'COMPLETED',
        phonepeOrderId: status.orderId || freshPayment.phonepeOrderId || null,
        updatedAt: FieldValue.serverTimestamp(),
      });
      if (lockRef && lockSnap?.exists) {
        tx.update(lockRef, { status: 'duplicate_paid', updatedAt: FieldValue.serverTimestamp() });
      }
      tx.create(duplicateNotification({
        merchantOrderId, payment: freshPayment, targetType, targetId, rejected: app.status === 'rejected',
      }), {
        recipientRole: 'admin',
        recipientUid: null,
        title: app.status === 'rejected'
          ? 'Late PhonePe payment on rejected application: refund review needed'
          : 'Duplicate PhonePe payment received: refund review needed',
        message: 'PhonePe confirmed another payment for application ' + freshPayment.applicationId +
          '. Order ' + merchantOrderId + ' received ₹' + Number(freshPayment.amount).toLocaleString('en-IN') +
          '. Review the provider dashboard and initiate any required refund.',
        applicationId: freshPayment.applicationId,
        createdAt: FieldValue.serverTimestamp(),
        read: false,
      });
      return { paid: true, duplicatePaid: true, status: app.status };
    }

    if (app.status !== 'payment_pending' && !PAID_APPLICATION_STATUSES.has(String(app.status || ''))) {
      throw new Error('The application is no longer in a payable state.');
    }

    tx.update(paymentRef, {
      status: 'SUCCESS',
      providerOrderStatus: 'COMPLETED',
      phonepeOrderId: status.orderId || freshPayment.phonepeOrderId || null,
      phonepePaymentDetails: Array.isArray(status.paymentDetails)
        ? status.paymentDetails.slice(0, 5).map(item => ({
            transactionId: item.transactionId || null,
            paymentMode: item.paymentMode || null,
            state: item.state || null,
            amount: Number(item.amount || 0),
          }))
        : [],
      verifiedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });

    if (lockRef && lockSnap?.exists) {
      tx.update(lockRef, { status: 'paid', updatedAt: FieldValue.serverTimestamp() });
    }

    if (app.status === 'payment_pending') {
      tx.update(targetRef, {
        status: 'manual_verification_pending',
        paymentOrderId: merchantOrderId,
        currentOrderId: merchantOrderId,
        paymentProvider: 'phonepe',
        automaticVerification: {
          ...(app.automaticVerification || {}),
          paymentVerified: true,
          checkedAt: FieldValue.serverTimestamp(),
        },
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.create(db.collection('notifications').doc('phonepe-applicant-' + merchantOrderId), {
        recipientUid: freshPayment.uid,
        title: 'Registration payment confirmed',
        message: 'Your PhonePe registration payment is confirmed. Your application is awaiting admin review.',
        applicationId: freshPayment.applicationId,
        createdAt: FieldValue.serverTimestamp(),
        read: false,
      });
      tx.create(db.collection('notifications').doc('phonepe-admin-' + merchantOrderId), {
        recipientRole: 'admin',
        recipientUid: null,
        title: 'Paid agent application ready for review',
        message: 'Application ' + freshPayment.applicationId + ' has paid ₹' +
          Number(freshPayment.amount).toLocaleString('en-IN') + ' through PhonePe and is awaiting manual review.',
        applicationId: freshPayment.applicationId,
        createdAt: FieldValue.serverTimestamp(),
        read: false,
      });
    }

    return { paid: true, status: app.status === 'payment_pending' ? 'manual_verification_pending' : app.status };
  });
}
