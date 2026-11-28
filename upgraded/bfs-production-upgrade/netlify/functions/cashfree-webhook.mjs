import { createHmac, timingSafeEqual } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';
import { sendEmail } from './shared/email.mjs';

function cashfreeBase() { return process.env.CASHFREE_ENV === 'production' ? 'https://api.cashfree.com/pg' : 'https://sandbox.cashfree.com/pg'; }
function validSignature(raw, timestamp, received, secret) {
  const expected = createHmac('sha256', secret).update(timestamp + raw).digest('base64');
  const a = Buffer.from(expected); const b = Buffer.from(received || '');
  return a.length === b.length && timingSafeEqual(a, b);
}
export default async (request) => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  const raw = await request.text();
  try {
    const timestamp = request.headers.get('x-webhook-timestamp') || '';
    const signature = request.headers.get('x-webhook-signature') || '';
    if (!process.env.CASHFREE_CLIENT_SECRET || !timestamp || !validSignature(raw, timestamp, signature, process.env.CASHFREE_CLIENT_SECRET)) {
      return json(401, { error: 'Invalid webhook signature.' });
    }
    const event = JSON.parse(raw);
    const orderId = event?.data?.order?.order_id || event?.data?.order_id;
    if (!orderId) return json(200, { received: true, ignored: true });
    const paymentRef = db.collection('payments').doc(orderId);
    const paySnap = await paymentRef.get();
    if (!paySnap.exists) return json(200, { received: true, ignored: true });
    const payment = paySnap.data();
    if (payment.status === 'SUCCESS') return json(200, { received: true, duplicate: true });
    const eventType = String(event?.type || '');
    if (eventType.toLowerCase().includes('failed')) {
      await db.runTransaction(async (tx) => {
  const latestPayment = await tx.get(paymentRef);
  if (!latestPayment.exists) return;

  const latestStatus = latestPayment.data()?.status;

  tx.set(paymentRef, {
    ...(latestStatus === 'SUCCESS' ? {} : { status: 'PENDING' }),
    lastPaymentAttemptStatus: 'FAILED',
    lastWebhookType: eventType,
    lastWebhookAt: FieldValue.serverTimestamp(),
    cashfreePaymentId: event?.data?.payment?.cf_payment_id || null
  }, { merge: true });
});
      await db.collection('notifications').add({ recipientUid: payment.uid, title:'Registration payment failed', message:'Cashfree reported a failed payment. You can sign in to retry payment; no agent access has been enabled.', applicationId:payment.applicationId, createdAt:FieldValue.serverTimestamp(), read:false });
      return json(200, { received:true, verified:true, failed:true });
    }
    const verify = await fetch(`${cashfreeBase()}/orders/${encodeURIComponent(orderId)}`, {
      headers: { 'x-api-version': process.env.CASHFREE_API_VERSION || '2023-08-01', 'x-client-id': process.env.CASHFREE_CLIENT_ID, 'x-client-secret': process.env.CASHFREE_CLIENT_SECRET },
    });
    const order = await verify.json().catch(() => ({}));
    if (!verify.ok || order.order_status !== 'PAID' || Number(order.order_amount) !== Number(payment.amount) || order.order_currency !== 'INR') {
      return json(200, { received: true, verified: false });
    }
    let newlyVerified=false;
    await db.runTransaction(async tx => {
      const freshPayment = await tx.get(paymentRef);
      const appRef = db.collection('agentApplications').doc(payment.applicationId);
      const appSnap = await tx.get(appRef);
      if (freshPayment.data()?.status === 'SUCCESS') return;
      if (!appSnap.exists || appSnap.data().uid !== payment.uid || appSnap.data().currentOrderId !== orderId) throw new Error('Payment/application relationship check failed.');
      newlyVerified=true;
      tx.update(paymentRef, { status: 'SUCCESS', verifiedAt: FieldValue.serverTimestamp(), providerOrderStatus: order.order_status, cashfreePaymentId:event?.data?.payment?.cf_payment_id || null, paymentMethod:event?.data?.payment?.payment_method || null, lastWebhookType:eventType });
      tx.update(appRef, {
        status: 'manual_verification_pending',
        automaticVerification: { ...appSnap.data().automaticVerification, paymentVerified: true, checkedAt: FieldValue.serverTimestamp() },
        paymentOrderId: orderId, updatedAt: FieldValue.serverTimestamp(),
      });
      tx.create(db.collection('notifications').doc(), { recipientUid: payment.uid, title: 'Registration payment confirmed', message: 'Your ₹' + payment.amount + ' registration payment is confirmed. Your application is awaiting admin review.', applicationId: payment.applicationId, createdAt: FieldValue.serverTimestamp(), read: false });
      tx.create(db.collection('notifications').doc(), { recipientRole: 'admin', title: 'Paid CSC application ready for review', message: `Application ${payment.applicationId} has paid ₹${payment.amount} and is awaiting manual verification.`, applicationId: payment.applicationId, recipientUid: null, createdAt: FieldValue.serverTimestamp(), read: false });
    });
    if(newlyVerified){
      const appData=(await db.collection('agentApplications').doc(payment.applicationId).get()).data();
      if(appData?.email)await sendEmail({to:appData.email,name:appData.fullName,subject:'Bharat Financial Services — registration payment received',text:`Hello ${appData.fullName},\n\nYour ₹${payment.amount} registration payment has been confirmed. Your CSC Agent application is now awaiting manual verification.\n\nApplication ID: ${payment.applicationId}\n\nBharat Financial Services`});
      if(process.env.ADMIN_NOTIFICATION_EMAIL)await sendEmail({to:process.env.ADMIN_NOTIFICATION_EMAIL,name:'Bharat Financial Services Admin',subject:'Paid CSC application awaiting review',text:`A CSC agent application has completed its Cashfree payment.\nApplication: ${payment.applicationId}\nApplicant: ${appData?.fullName||'Applicant'}\nAmount: INR ${payment.amount}\nPlease sign in to the admin dashboard to review it.`});
    }
    return json(200, { received: true, verified: true });
  } catch (error) {
    console.error('cashfree-webhook', error);
    return json(500, { error: 'Webhook processing failed.' });
  }
};
