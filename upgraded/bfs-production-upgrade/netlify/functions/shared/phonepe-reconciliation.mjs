import { db, FieldValue } from './admin.mjs';
import { phonePeStatusConfirmsPayment } from './phonepe.mjs';

const PAID_APPLICATION_STATUSES = new Set([
  'manual_verification_pending',
  'additional_information_requested',
  'payment_completed',
  'approved',
]);

export async function reconcilePhonePePayment({ merchantOrderId, status }) {
  const paymentRef = db.collection('payments').doc(String(merchantOrderId));
  const paymentSnap = await paymentRef.get();
  if (!paymentSnap.exists) return { ignored: true, reason: 'payment_not_found' };
  const payment = paymentSnap.data();
  if (payment.provider !== 'phonepe' || !payment.applicationId || !payment.uid) {
    return { ignored: true, reason: 'payment_provider_mismatch' };
  }

  if (!phonePeStatusConfirmsPayment(status, merchantOrderId, Number(payment.amountPaise))) {
    return {
      paid: false,
      providerStatus: String(status?.state || 'UNKNOWN').toUpperCase(),
    };
  }

  return db.runTransaction(async tx => {
    const freshPaymentSnap = await tx.get(paymentRef);
    if (!freshPaymentSnap.exists) return { ignored: true };
    const freshPayment = freshPaymentSnap.data();
    const appRef = db.collection('agentApplications').doc(String(freshPayment.applicationId));
    const appSnap = await tx.get(appRef);
    if (
      freshPayment.provider !== 'phonepe' ||
      !freshPayment.uid ||
      !freshPayment.applicationId ||
      !appSnap.exists ||
      appSnap.data().uid !== freshPayment.uid ||
      Number(freshPayment.amountPaise) !== Number(status.amount) ||
      (status.merchantOrderId && status.merchantOrderId !== merchantOrderId)
    ) {
      throw new Error('PhonePe payment/application relationship verification failed.');
    }

    const app = appSnap.data();
    if (freshPayment.status === 'SUCCESS') {
      return { paid: true, alreadyPaid: true, status: app.status };
    }
    if (freshPayment.status === 'DUPLICATE_PAID') {
      return { paid: true, duplicatePaid: true, status: app.status };
    }

    const existingPaidOrderId = app.paymentOrderId || app.currentOrderId || null;
    if (String(app.status || '') === 'rejected' ||
        (PAID_APPLICATION_STATUSES.has(String(app.status || '')) && existingPaidOrderId !== merchantOrderId)) {
      tx.update(paymentRef, {
        status: 'DUPLICATE_PAID',
        duplicatePaidAt: FieldValue.serverTimestamp(),
        providerOrderStatus: 'COMPLETED',
        phonepeOrderId: status.orderId || freshPayment.phonepeOrderId || null,
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.create(db.collection('notifications').doc('phonepe-duplicate-' + merchantOrderId), {
        recipientRole: 'admin',
        recipientUid: null,
        title: app.status === 'rejected' ? 'Late PhonePe payment on rejected application: refund review needed' : 'Duplicate PhonePe payment received: refund review needed',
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

    if (app.status === 'payment_pending') {
      tx.update(appRef, {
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
