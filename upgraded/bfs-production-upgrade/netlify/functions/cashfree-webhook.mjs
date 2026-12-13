import { createHmac, timingSafeEqual, createHash } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';
import { sendEmail } from './shared/email.mjs';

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
function validSignature(raw, timestamp, received, secret) {
  const expected = createHmac('sha256', secret).update(timestamp + raw).digest('base64');
  const a = Buffer.from(expected);
  const b = Buffer.from(received || '');
  return a.length === b.length && timingSafeEqual(a, b);
}
function queueConfirmationEmails(tx, orderId, application, amount, applicationId) {
  const collection = db.collection('paymentEmailOutbox');
  const applicantText =
    `Hello ${application.fullName || 'Applicant'},\n\nYour INR ${amount} registration payment has been confirmed. Your CSC Agent application is awaiting manual verification.\n\nApplication ID: ${applicationId}\n\nBharat Financial Services`;
  if (application.email) {
    tx.create(collection.doc(`${orderId}-applicant`), {
      orderId,
      to: application.email,
      name: application.fullName || 'Applicant',
      subject: 'Bharat Financial Services — registration payment received',
      text: applicantText,
      status: 'pending',
      attempts: 0,
      createdAt: FieldValue.serverTimestamp(),
    });
  }
  if (process.env.ADMIN_NOTIFICATION_EMAIL) {
    tx.create(collection.doc(`${orderId}-admin`), {
      orderId,
      to: process.env.ADMIN_NOTIFICATION_EMAIL,
      name: 'Bharat Financial Services Admin',
      subject: 'Paid CSC application awaiting review',
      text: `A CSC agent application has completed its Cashfree payment.\nApplication: ${applicationId}\nApplicant: ${application.fullName || 'Applicant'}\nAmount: INR ${amount}\nPlease sign in to the admin dashboard to review it.`,
      status: 'pending',
      attempts: 0,
      createdAt: FieldValue.serverTimestamp(),
    });
  }
}
async function deliverPendingConfirmationEmails(orderId) {
  for (const target of ['applicant', 'admin']) {
    const ref = db.collection('paymentEmailOutbox').doc(`${orderId}-${target}`);
    let claimed = null;
    try {
      claimed = await db.runTransaction(async tx => {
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
    recipientRole: 'admin',
    recipientUid: null,
    title: 'Duplicate payment received: refund needed',
    message: `Duplicate payment received: refund needed, order ${orderId}. Application ${applicationId} was already paid via order ${paidOrderId || 'an earlier order'}. Amount: INR ${amount}.`,
    applicationId,
    createdAt: FieldValue.serverTimestamp(),
    read: false,
  };
}

export default async (request) => {
  const timestamp = request.headers.get('x-webhook-timestamp') || '';
  const signature = request.headers.get('x-webhook-signature') || '';
  const hasSecret = Boolean(process.env.CASHFREE_CLIENT_SECRET);

  // Log only diagnostic booleans and request metadata. Never log credentials,
  // signature values, timestamps, or the webhook payload.
  console.info('[cashfree-webhook] request received', {
    method: request.method,
    hasWebhookTimestamp: Boolean(timestamp),
    hasWebhookSignature: Boolean(signature),
    hasClientSecret: hasSecret,
  });

  if (request.method !== 'POST') return methodNotAllowed('POST');
  const raw = await request.text();
  console.info('[cashfree-webhook] POST body received', { bodyLength: raw.length });

  try {
    if (!hasSecret || !timestamp || !signature) {
      console.warn('[cashfree-webhook] rejected: missing signature configuration or headers', {
        hasWebhookTimestamp: Boolean(timestamp),
        hasWebhookSignature: Boolean(signature),
        hasClientSecret: hasSecret,
      });
      return json(401, { error: 'Invalid webhook signature.' });
    }
    if (!validSignature(raw, timestamp, signature, process.env.CASHFREE_CLIENT_SECRET)) {
      console.warn('[cashfree-webhook] rejected: signature verification failed');
      return json(401, { error: 'Invalid webhook signature.' });
    }

    const event = JSON.parse(raw);
    const orderId = event?.data?.order?.order_id || event?.data?.order_id;
    if (!orderId) return json(200, { received: true, ignored: true });

    const paymentRef = db.collection('payments').doc(orderId);
    const paySnap = await paymentRef.get();
    if (!paySnap.exists) return json(200, { received: true, ignored: true });

    const payment = paySnap.data();
    if (payment.status === 'SUCCESS') {
      await deliverPendingConfirmationEmails(orderId);
      return json(200, { received: true, duplicate: true });
    }
    if (payment.status === 'DUPLICATE_PAID') {
      return json(200, { received: true, duplicate: true, duplicatePaid: true });
    }

    const eventType = String(event?.type || '');
    if (eventType.toLowerCase().includes('failed')) {
      const cfPaymentId = String(event?.data?.payment?.cf_payment_id || '');
      const attemptKey = createHash('sha256')
        .update(`${orderId}:${cfPaymentId || raw}`)
        .digest('hex');
      const eventRef = db.collection('cashfreeWebhookEvents').doc(attemptKey);
      const notificationRef = db.collection('notifications').doc(`cashfree-failed-${attemptKey}`);

      await db.runTransaction(async tx => {
        const latestPayment = await tx.get(paymentRef);
        const priorEvent = await tx.get(eventRef);
        if (!latestPayment.exists || priorEvent.exists) return;

        tx.create(eventRef, {
          orderId, cfPaymentId: cfPaymentId || null,
          eventType, createdAt: FieldValue.serverTimestamp(),
        });

        const latestStatus = latestPayment.data().status;
        if (['SUCCESS', 'DUPLICATE_PAID'].includes(latestStatus)) return;

        tx.update(paymentRef, {
          status: 'PENDING',
          lastPaymentAttemptStatus: 'FAILED',
          lastWebhookType: eventType,
          lastWebhookAt: FieldValue.serverTimestamp(),
          cashfreePaymentId: cfPaymentId || null,
        });
        tx.create(notificationRef, {
          recipientUid: payment.uid,
          title: 'Registration payment failed',
          message: `Cashfree reported a failed payment attempt${cfPaymentId ? ` (${cfPaymentId})` : ''}. You can retry payment; no agent access has been enabled.`,
          applicationId: payment.applicationId,
          createdAt: FieldValue.serverTimestamp(),
          read: false,
        });
      });

      return json(200, { received: true, verified: true, failed: true });
    }

    const verify = await fetch(`${cashfreeBase()}/orders/${encodeURIComponent(orderId)}`, {
      headers: {
        'x-api-version': process.env.CASHFREE_API_VERSION || '2023-08-01',
        'x-client-id': process.env.CASHFREE_CLIENT_ID,
        'x-client-secret': process.env.CASHFREE_CLIENT_SECRET,
      },
    });
    const order = await verify.json().catch(() => ({}));
    if (
      !verify.ok ||
      order.order_status !== 'PAID' ||
      Number(order.order_amount) !== Number(payment.amount) ||
      order.order_currency !== 'INR'
    ) {
      return json(200, { received: true, verified: false });
    }

    const transactionResult = await db.runTransaction(async tx => {
      const freshPaymentSnap = await tx.get(paymentRef);
      if (!freshPaymentSnap.exists) return { ignored: true };

      const freshPayment = freshPaymentSnap.data();
      if (freshPayment.status === 'SUCCESS') return { alreadyPaid: true };
      if (freshPayment.status === 'DUPLICATE_PAID') return { duplicatePaid: true };

      const appRef = db.collection('agentApplications').doc(freshPayment.applicationId);
      const appSnap = await tx.get(appRef);
      if (
        !appSnap.exists ||
        freshPayment.applicationId !== appRef.id ||
        freshPayment.uid !== appSnap.data().uid
      ) {
        throw new Error('Payment/application relationship check failed.');
      }

      const application = appSnap.data();
      if (application.status === 'payment_pending') {
        tx.update(paymentRef, {
          status: 'SUCCESS',
          verifiedAt: FieldValue.serverTimestamp(),
          providerOrderStatus: order.order_status,
          cashfreePaymentId: event?.data?.payment?.cf_payment_id || null,
          paymentMethod: event?.data?.payment?.payment_method || null,
          lastWebhookType: eventType,
        });
        tx.update(appRef, {
          status: 'manual_verification_pending',
          currentOrderId: orderId,
          paymentOrderId: orderId,
          automaticVerification: {
            ...application.automaticVerification,
            paymentVerified: true,
            checkedAt: FieldValue.serverTimestamp(),
          },
          updatedAt: FieldValue.serverTimestamp(),
        });
        tx.create(db.collection('notifications').doc(), {
          recipientUid: freshPayment.uid,
          title: 'Registration payment confirmed',
          message: `Your ₹${freshPayment.amount} registration payment is confirmed. Your application is awaiting admin review.`,
          applicationId: freshPayment.applicationId,
          createdAt: FieldValue.serverTimestamp(),
          read: false,
        });
        tx.create(db.collection('notifications').doc(), {
          recipientRole: 'admin',
          title: 'Paid CSC application ready for review',
          message: `Application ${freshPayment.applicationId} has paid ₹${freshPayment.amount} and is awaiting manual verification.`,
          applicationId: freshPayment.applicationId,
          recipientUid: null,
          createdAt: FieldValue.serverTimestamp(),
          read: false,
        });
        queueConfirmationEmails(tx, orderId, application, freshPayment.amount, freshPayment.applicationId);
        return { newlyVerified: true, status: 'manual_verification_pending' };
      }

      if (PAID_APPLICATION_STATUSES.has(application.status)) {
        const paidOrderId = application.paymentOrderId || application.currentOrderId || null;
        if (paidOrderId !== orderId) {
          tx.update(paymentRef, {
            status: 'DUPLICATE_PAID',
            duplicatePaidAt: FieldValue.serverTimestamp(),
            providerOrderStatus: order.order_status,
            cashfreePaymentId: event?.data?.payment?.cf_payment_id || null,
            lastWebhookType: eventType,
          });
          tx.create(db.collection('notifications').doc(), duplicatePaymentNotification(
            freshPayment.applicationId, orderId, freshPayment.amount, paidOrderId
          ));
          return { duplicatePaid: true, status: application.status };
        }

        tx.update(paymentRef, {
          status: 'SUCCESS',
          verifiedAt: FieldValue.serverTimestamp(),
          providerOrderStatus: order.order_status,
          cashfreePaymentId: event?.data?.payment?.cf_payment_id || null,
          paymentMethod: event?.data?.payment?.payment_method || null,
          lastWebhookType: eventType,
        });
        return { alreadyPaid: true, status: application.status };
      }

      throw new Error('Application is not in a payable state.');
    });

    if (transactionResult.duplicatePaid) {
      return json(200, { received: true, verified: true, duplicatePaid: true });
    }
    if (!transactionResult.ignored) {
      await deliverPendingConfirmationEmails(orderId);
    }
    return json(200, { received: true, verified: true });
  } catch (error) {
    console.error('cashfree-webhook', error);
    return json(500, { error: 'Webhook processing failed.' });
  }
};
