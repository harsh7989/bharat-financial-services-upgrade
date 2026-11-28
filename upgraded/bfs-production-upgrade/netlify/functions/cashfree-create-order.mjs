import { randomUUID } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { audit } from './shared/audit.mjs';
import { json, parseJson, badRequest, methodNotAllowed } from './shared/http.mjs';

function cashfreeBase() { return process.env.CASHFREE_ENV === 'production' ? 'https://api.cashfree.com/pg' : 'https://sandbox.cashfree.com/pg'; }

export default async (request) => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  let lockRef=null; let paymentRef=null; let orderId=null;
  try {
    const user = await requireUser(request, ['applicant']);
    await rateLimit(user,'cashfree-order',4,10*60*1000);
    const body = await parseJson(request);
    const applicationId = String(body?.applicationId || '');
    if (!/^[A-Za-z0-9_-]{10,80}$/.test(applicationId)) return badRequest('Invalid application ID.');
    const appRef = db.collection('agentApplications').doc(applicationId);
    const appSnap = await appRef.get();
    if (!appSnap.exists || appSnap.data().uid !== user.uid) return badRequest('Application not found.', 404);
    const application = appSnap.data();
    if (['manual_verification_pending','additional_information_requested','payment_completed','approved','rejected'].includes(application.status)) return badRequest('This application has already been paid or reviewed.', 409);
    if (application.currentOrderId) {
      const existingPayment = await db.collection('payments').doc(application.currentOrderId).get();
      const p = existingPayment.data();
      const createdMs = p?.createdAt?.toMillis?.() || 0;
      // Reuse a pending Cashfree order rather than creating another payable order.
      // Payment failures can be individual attempts while the provider order remains active.
      if (p?.status === 'PENDING' && p.paymentSessionId) {
        return json(200, { orderId:p.orderId, paymentSessionId:p.paymentSessionId, amount:p.amount, currency:'INR', mode:p.environment === 'production' ? 'production' : 'sandbox' });
      }
      if (p?.status === 'SUCCESS') return badRequest('Payment is already confirmed for this application.', 409);
    }
    if (!process.env.CASHFREE_CLIENT_ID || !process.env.CASHFREE_CLIENT_SECRET) return json(503, { error: 'Cashfree server credentials have not been configured.' });
    const setting = await db.collection('settings').doc('registration').get();
    const amount = Number(setting.data()?.fee ?? 499);
    if (!Number.isFinite(amount) || amount < 1 || amount > 10000) return badRequest('Registration fee configuration is invalid.', 500);

    // Acquire a short Firestore lock before calling Cashfree. This prevents two tabs
    // from creating separate payable orders for the same application at once.
    orderId = `bfs_${applicationId.slice(0,12)}_${randomUUID().replace(/-/g,'').slice(0,12)}`;
    lockRef=db.collection('paymentOrderLocks').doc(applicationId);
    const now=Date.now();
    await db.runTransaction(async tx=>{
      const snap=await tx.get(lockRef);const lock=snap.exists?snap.data():{};
      if(lock.status==='creating'&&now-Number(lock.createdAtMs||now)<90*1000)throw Object.assign(new Error('A payment order is already being prepared. Please wait a moment and retry.'),{status:409});
      tx.set(lockRef,{applicationId,uid:user.uid,orderId,status:'creating',createdAtMs:now,updatedAt:FieldValue.serverTimestamp()});
    });

    paymentRef=db.collection('payments').doc(orderId);
    await paymentRef.create({orderId,applicationId,uid:user.uid,amount,currency:'INR',status:'CREATING',provider:'cashfree',environment:process.env.CASHFREE_ENV==='production'?'production':'sandbox',createdAt:FieldValue.serverTimestamp()});
    await appRef.update({currentOrderId:orderId,registrationFee:amount,updatedAt:FieldValue.serverTimestamp()});

    const baseUrl = (process.env.APP_ORIGIN || new URL(request.url).origin).replace(/\/$/, '');
    const payload = {
      order_id: orderId, order_amount: amount, order_currency: 'INR',
      customer_details: { customer_id: user.uid.slice(0,50), customer_phone: application.mobile, customer_email: user.email },
      order_note: `Bharat Financial Services CSC Agent Registration ${applicationId}`,
      order_meta: { return_url: `${baseUrl}/?payment_return=1&application_id=${encodeURIComponent(applicationId)}` },
    };
    const response = await fetch(`${cashfreeBase()}/orders`, {
      method: 'POST', headers: {
        'content-type': 'application/json', 'x-api-version': process.env.CASHFREE_API_VERSION || '2023-08-01',
        'x-client-id': process.env.CASHFREE_CLIENT_ID, 'x-client-secret': process.env.CASHFREE_CLIENT_SECRET,
        'x-idempotency-key': randomUUID(),
      }, body: JSON.stringify(payload),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.payment_session_id) {
      console.error('Cashfree order create failed', response.status, result);
      await paymentRef.update({status:'FAILED',providerErrorCode:result.code||null,updatedAt:FieldValue.serverTimestamp()});
      await lockRef.set({status:'failed',updatedAt:FieldValue.serverTimestamp()},{merge:true});
      return json(502, { error: 'Cashfree could not create the payment order. Please retry.' });
    }
    await paymentRef.update({status:'PENDING',paymentSessionId:result.payment_session_id,cashfreeCfOrderId:result.cf_order_id||null,updatedAt:FieldValue.serverTimestamp()});
    await lockRef.set({status:'pending',paymentSessionId:result.payment_session_id,updatedAt:FieldValue.serverTimestamp()},{merge:true});
    await audit(user, 'cashfree.order-created', 'payment', orderId, { applicationId, amount, environment: process.env.CASHFREE_ENV === 'production' ? 'production' : 'sandbox' });
    return json(200, { orderId, paymentSessionId: result.payment_session_id, amount, currency: 'INR', mode: process.env.CASHFREE_ENV === 'production' ? 'production' : 'sandbox' });
  } catch (error) {
    if(lockRef&&error?.status!==409) await lockRef.set({status:'failed',updatedAt:FieldValue.serverTimestamp()},{merge:true}).catch(()=>{});
    if(paymentRef) await paymentRef.set({status:'FAILED',updatedAt:FieldValue.serverTimestamp()},{merge:true}).catch(()=>{});
    console.error('cashfree-create-order', error);
    return json(errorStatus(error), { error: error.message || 'Could not start payment.' });
  }
};
