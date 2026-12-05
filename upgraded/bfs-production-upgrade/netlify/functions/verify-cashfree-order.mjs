import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { json, badRequest, methodNotAllowed, parseJson } from './shared/http.mjs';
import { sendEmail } from './shared/email.mjs';
import { rateLimit } from './shared/rate-limit.mjs';

function cashfreeBase() {
  return process.env.CASHFREE_ENV === 'production'
    ? 'https://api.cashfree.com/pg'
    : 'https://sandbox.cashfree.com/pg';
}
const PAID_APPLICATION_STATUSES = new Set([
  'manual_verification_pending',
  'additional_information_requested',
  'payment_completed',
  'approved',
  'rejected',
]);
function queueConfirmationEmails(tx, orderId, application, amount, applicationId, fallbackEmail) {
  const collection = db.collection('paymentEmailOutbox');
  const to = application.email || fallbackEmail;
  if (to) {
    tx.create(collection.doc(`${orderId}-applicant`), {
      orderId, to, name: application.fullName || 'Applicant',
      subject: 'Bharat Financial Services — registration payment received',
      text: `Hello ${application.fullName || 'Applicant'},\n\nYour INR ${amount} registration payment has been confirmed. Your CSC Agent application is awaiting manual verification.\n\nApplication ID: ${applicationId}\n\nBharat Financial Services`,
      status: 'pending', attempts: 0, createdAt: FieldValue.serverTimestamp(),
    });
  }
  if (process.env.ADMIN_NOTIFICATION_EMAIL) {
    tx.create(collection.doc(`${orderId}-admin`), {
      orderId, to: process.env.ADMIN_NOTIFICATION_EMAIL,
      name: 'Bharat Financial Services Admin',
      subject: 'Paid CSC application awaiting review',
      text: `A CSC agent application has completed its Cashfree payment.\nApplication: ${applicationId}\nApplicant: ${application.fullName || 'Applicant'}\nAmount: INR ${amount}\nPlease sign in to the admin dashboard to review it.`,
      status: 'pending', attempts: 0, createdAt: FieldValue.serverTimestamp(),
    });
  }
}
async function deliverPendingConfirmationEmails(orderId) {
  for (const target of ['applicant', 'admin']) {
    const ref = db.collection('paymentEmailOutbox').doc(`${orderId}-${target}`);
    try {
      const claimed = await db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        if (!snap.exists) return null;
        const data = snap.data();
        if (['sent', 'skipped'].includes(data.status)) return null;
        if (data.status === 'sending' && Date.now() - Number(data.sendingAtMs || 0) < 120000) return null;
        tx.update(ref, {
          status: 'sending',
          sendingAtMs: Date.now(),
          attempts: Number(data.attempts || 0) + 1,
          updatedAt: FieldValue.serverTimestamp(),
        });
        return data;
      });
      if (!claimed) continue;
      const delivery = await sendEmail({
        to: claimed.to,
        name: claimed.name,
        subject: claimed.subject,
        text: claimed.text,
      });
      if (!delivery?.sent && !delivery?.skipped) {
        throw new Error(delivery?.error || 'Email delivery was not confirmed.');
      }
      await ref.update({
        status: delivery.sent ? 'sent' : 'skipped',
        ...(delivery.sent
          ? { sentAt: FieldValue.serverTimestamp() }
          : { skipReason: 'email_not_configured' }),
        updatedAt: FieldValue.serverTimestamp(),
      });
    } catch (error) {
      console.error(`Payment confirmation email delivery failed (${target})`, error);
      await ref.set({
        status: 'pending',
        lastError: String(error?.message || 'Email delivery failed').slice(0, 300),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true }).catch(() => {});
    }
  }
}
function duplicatePaymentNotification(applicationId, orderId, amount, paidOrderId) {
  return {
    recipientRole: 'admin', recipientUid: null,
    title: 'Duplicate payment received: refund needed',
    message: `Duplicate payment received: refund needed, order ${orderId}. Application ${applicationId} was already paid via order ${paidOrderId || 'an earlier order'}. Amount: INR ${amount}.`,
    applicationId, createdAt: FieldValue.serverTimestamp(), read: false,
  };
}

export default async (request) => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const user = await requireUser(request, ['applicant']);
    await rateLimit(user, 'verify-cashfree-order', 10, 10 * 60 * 1000);

    const body = await parseJson(request);
    const appSnap = await db.collection('agentApplications')
      .where('uid', '==', user.uid).limit(1).get();
    if (appSnap.empty) return badRequest('No application found.', 404);

    const appDoc = appSnap.docs[0];
    const app = appDoc.data();
    const returnedOrderId = String(
      body?.orderId || new URL(request.url).searchParams.get('order_id') || ''
    );
    const orderId = returnedOrderId || app.currentOrderId;
    if (!orderId) return json(200, { status: app.status });
    if (!/^[A-Za-z0-9_-]{3,100}$/.test(String(orderId))) {
      return badRequest('Invalid payment order ID.');
    }

    const paymentRef = db.collection('payments').doc(String(orderId));
    const paymentSnap = await paymentRef.get();
    if (
      !paymentSnap.exists ||
      paymentSnap.data().applicationId !== appDoc.id ||
      paymentSnap.data().uid !== user.uid
    ) {
      return badRequest('Payment record not found.', 404);
    }

    const payment = paymentSnap.data();
    if (payment.status === 'SUCCESS') {
      await deliverPendingConfirmationEmails(orderId);
      return json(200, { status: app.status, paid: true });
    }
    if (payment.status === 'DUPLICATE_PAID') {
      return json(200, { status: app.status, paid: true, duplicatePaid: true });
    }

    const response = await fetch(`${cashfreeBase()}/orders/${encodeURIComponent(orderId)}`, {
      headers: {
        'x-api-version': process.env.CASHFREE_API_VERSION || '2023-08-01',
        'x-client-id': process.env.CASHFREE_CLIENT_ID,
        'x-client-secret': process.env.CASHFREE_CLIENT_SECRET,
      },
    });
    const order = await response.json().catch(() => ({}));
    if (!response.ok) {
      return json(502, { error: 'Unable to verify payment with Cashfree. Try again shortly.' });
    }
    if (
      order.order_status !== 'PAID' ||
      Number(order.order_amount) !== Number(payment.amount) ||
      order.order_currency !== 'INR'
    ) {
      return json(200, { status: app.status, paid: false, providerStatus: order.order_status || 'PENDING' });
    }

    const result = await db.runTransaction(async tx => {
      const freshPaymentSnap = await tx.get(paymentRef);
      const freshAppSnap = await tx.get(appDoc.ref);
      if (!freshPaymentSnap.exists || !freshAppSnap.exists) {
        throw new Error('Payment/application relationship check failed.');
      }

      const freshPayment = freshPaymentSnap.data();
      const freshApp = freshAppSnap.data();
      if (
        freshPayment.applicationId !== appDoc.id ||
        freshPayment.uid !== freshApp.uid ||
        freshApp.uid !== user.uid
      ) {
        throw new Error('Payment/application relationship check failed.');
      }
      if (freshPayment.status === 'SUCCESS') {
        return { status: freshApp.status, alreadyPaid: true };
      }
      if (freshPayment.status === 'DUPLICATE_PAID') {
        return { status: freshApp.status, duplicatePaid: true };
      }

      if (freshApp.status === 'payment_pending') {
        tx.update(paymentRef, {
          status: 'SUCCESS',
          verifiedAt: FieldValue.serverTimestamp(),
          providerOrderStatus: 'PAID',
        });
        tx.update(appDoc.ref, {
          status: 'manual_verification_pending',
          currentOrderId: orderId,
          paymentOrderId: orderId,
          automaticVerification: {
            ...freshApp.automaticVerification,
            paymentVerified: true,
            checkedAt: FieldValue.serverTimestamp(),
          },
          updatedAt: FieldValue.serverTimestamp(),
        });
        tx.create(db.collection('notifications').doc(), {
          recipientUid: user.uid,
          title: 'Registration payment confirmed',
          message: 'Your registration payment is confirmed. Your application is awaiting admin review.',
          applicationId: appDoc.id,
          createdAt: FieldValue.serverTimestamp(),
          read: false,
        });
        tx.create(db.collection('notifications').doc(), {
          recipientRole: 'admin',
          title: 'Paid CSC application ready for review',
          message: `Application ${appDoc.id} has paid INR ${freshPayment.amount} and is awaiting manual verification.`,
          applicationId: appDoc.id,
          recipientUid: null,
          createdAt: FieldValue.serverTimestamp(),
          read: false,
        });
        queueConfirmationEmails(tx, orderId, freshApp, freshPayment.amount, appDoc.id, user.email);
        return { status: 'manual_verification_pending', newlyVerified: true };
      }

      if (PAID_APPLICATION_STATUSES.has(freshApp.status)) {
        const paidOrderId = freshApp.paymentOrderId || freshApp.currentOrderId || null;
        if (paidOrderId !== orderId) {
          tx.update(paymentRef, {
            status: 'DUPLICATE_PAID',
            duplicatePaidAt: FieldValue.serverTimestamp(),
            providerOrderStatus: 'PAID',
          });
          tx.create(db.collection('notifications').doc(), duplicatePaymentNotification(
            appDoc.id, orderId, freshPayment.amount, paidOrderId
          ));
          return { status: freshApp.status, duplicatePaid: true };
        }

        tx.update(paymentRef, {
          status: 'SUCCESS',
          verifiedAt: FieldValue.serverTimestamp(),
          providerOrderStatus: 'PAID',
        });
        return { status: freshApp.status, alreadyPaid: true };
      }

      throw new Error('Application is not in a payable state.');
    });

    await deliverPendingConfirmationEmails(orderId);
    return json(200, {
      status: result.status,
      paid: true,
      ...(result.duplicatePaid ? { duplicatePaid: true } : {}),
    });
  } catch (error) {
    console.error('verify-cashfree-order', error);
    return json(errorStatus(error), { error: error.message || 'Could not verify payment.' });
  }
};
