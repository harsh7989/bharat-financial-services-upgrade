import { randomUUID } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { audit } from './shared/audit.mjs';
import { json, parseJson, badRequest, methodNotAllowed } from './shared/http.mjs';
import { createYoupiPayment, youpiConfigured, youpiEnvironment, parseINRAmountToPaise } from './shared/youpi.mjs';

function publicOrigin() {
  const configured = String(process.env.BFS_PUBLIC_ORIGIN || '').trim();
  let parsed;
  try { parsed = new URL(configured); }
  catch { throw Object.assign(new Error('BFS_PUBLIC_ORIGIN must be configured in Netlify.'), { status: 503 }); }
  if (parsed.protocol !== 'https:' || parsed.pathname !== '/' || parsed.search || parsed.hash ||
      parsed.username || parsed.password) {
    throw Object.assign(new Error('BFS_PUBLIC_ORIGIN must be a clean HTTPS origin.'), { status: 503 });
  }
  return parsed.origin;
}

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  let paymentRef = null;
  let lockRef = null;
  let orderId = null;
  let gatewayRequestStarted = false;
  try {
    const user = await requireUser(request, ['applicant']);
    await rateLimit(user, 'youpi-create-order', 5, 10 * 60 * 1000);
    if (!youpiConfigured()) return json(503, { error: 'YouPI PG is not configured yet. Contact BFS before making a transfer.' });

    const body = await parseJson(request);
    const applicationId = String(body?.applicationId || '');
    if (!/^[A-Za-z0-9_-]{10,80}$/.test(applicationId)) return badRequest('Invalid application ID.');

    const appRef = db.collection('agentApplications').doc(applicationId);
    const appSnap = await appRef.get();
    if (!appSnap.exists || appSnap.data().uid !== user.uid) return badRequest('Application not found.', 404);
    const application = appSnap.data();
    if (application.paymentRequired === false || application.status !== 'payment_pending') {
      return badRequest('This application is not awaiting a registration payment.', 409);
    }

    const amountPaise = parseINRAmountToPaise(application.registrationFee);
    if (!amountPaise || amountPaise < 100 || amountPaise > 100000000) {
      return json(500, { error: 'Application fee configuration is invalid. Contact BFS support.' });
    }

    if (application.currentOrderId) {
      const existingRef = db.collection('payments').doc(String(application.currentOrderId));
      const existingSnap = await existingRef.get();
      if (existingSnap.exists) {
        const existing = existingSnap.data();
        if (existing.provider === 'youpi' && existing.uid === user.uid &&
            existing.status === 'PENDING' && existing.checkoutUrl) {
          return json(200, {
            orderId: existing.orderId,
            checkoutUrl: existing.checkoutUrl,
            amount: existing.amount,
            currency: 'INR',
            environment: existing.environment,
          });
        }
        if (existing.provider === 'youpi' &&
            ['CREATING', 'CREATE_UNKNOWN', 'OBSERVED_SUCCESS', 'MANUAL_REVIEW', 'RECONCILED', 'DUPLICATE_PAID'].includes(String(existing.status || ''))) {
          return badRequest('This YouPI payment is already active or awaiting reconciliation. Do not pay again; refresh your applicant portal.', 409);
        }
      }
    }

    orderId = 'bfsyp_' + randomUUID().replaceAll('-', '');
    paymentRef = db.collection('payments').doc(orderId);
    lockRef = db.collection('paymentOrderLocks').doc(applicationId);
    const origin = publicOrigin();
    const returnUrl = origin + '/workspace/?payment_return=1&provider=youpi&order_id=' + encodeURIComponent(orderId);

    await db.runTransaction(async tx => {
      const [freshApp, lockSnap] = await Promise.all([tx.get(appRef), tx.get(lockRef)]);
      if (!freshApp.exists || freshApp.data().uid !== user.uid ||
          freshApp.data().status !== 'payment_pending' || freshApp.data().paymentRequired === false) {
        throw Object.assign(new Error('Application is no longer awaiting payment.'), { status: 409 });
      }
      if (String(freshApp.data().currentOrderId || '') &&
          String(freshApp.data().currentOrderId) !== String(application.currentOrderId || '')) {
        throw Object.assign(new Error('A newer payment attempt was created. Refresh the applicant portal.'), { status: 409 });
      }
      const lock = lockSnap.exists ? lockSnap.data() : {};
      if (['creating', 'pending', 'observed_success', 'manual_review', 'create_unknown'].includes(String(lock.status || ''))) {
        const lockedId = String(lock.orderId || '');
        const lockedSnap = lockedId ? await tx.get(db.collection('payments').doc(lockedId)) : null;
        const lockedStatus = lockedSnap?.exists ? String(lockedSnap.data().status || 'UNKNOWN') : 'UNKNOWN';
        if (!['FAILED', 'EXPIRED', 'CANCELLED'].includes(lockedStatus)) {
          throw Object.assign(new Error('Another payment attempt is still active or unresolved. Contact BFS before trying again.'), { status: 409 });
        }
      }
      tx.create(paymentRef, {
        orderId,
        provider: 'youpi',
        environment: youpiEnvironment(),
        targetType: 'application',
        targetId: applicationId,
        applicationId,
        uid: user.uid,
        amount: amountPaise / 100,
        amountPaise,
        currency: 'INR',
        status: 'CREATING',
        createdAt: FieldValue.serverTimestamp(),
        createdAtMs: Date.now(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.update(appRef, {
        currentOrderId: orderId,
        paymentProvider: 'youpi',
        youpiPayment: {
          orderId,
          status: 'CREATING',
          expectedAmount: amountPaise / 100,
          updatedAt: FieldValue.serverTimestamp(),
        },
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.set(lockRef, {
        applicationId,
        uid: user.uid,
        orderId,
        provider: 'youpi',
        status: 'creating',
        updatedAt: FieldValue.serverTimestamp(),
      });
    });

    gatewayRequestStarted = true;
    const created = await createYoupiPayment({
      orderId,
      amountPaise,
      returnUrl,
      description: 'BFS agent application fee',
      customer: { name: application.fullName, email: application.email || user.email, phoneNumber: application.mobile },
      metadata: { bfsApplicationId: applicationId, agentType: application.agentType || 'csc' },
    });

    await db.runTransaction(async tx => {
      const [freshPayment, freshApp] = await Promise.all([tx.get(paymentRef), tx.get(appRef)]);
      if (!freshPayment.exists || !freshApp.exists ||
          freshPayment.data().provider !== 'youpi' ||
          freshApp.data().uid !== user.uid ||
          String(freshApp.data().currentOrderId || '') !== orderId) {
        throw new Error('BFS payment record changed while YouPI checkout was being created.');
      }
      tx.update(paymentRef, {
        status: 'PENDING',
        youpiPaymentId: created.paymentId,
        checkoutUrl: created.checkoutUrl,
        providerInitialStatus: created.status,
        queuePosition: created.queuePosition,
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.update(appRef, {
        youpiPayment: {
          orderId,
          paymentId: created.paymentId,
          status: 'PENDING',
          checkoutUrl: created.checkoutUrl,
          expectedAmount: amountPaise / 100,
          updatedAt: FieldValue.serverTimestamp(),
        },
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.set(lockRef, { status: 'pending', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    });

    await audit(user, 'youpi.payment-created', 'payment', orderId, {
      applicationId, amount: amountPaise / 100, environment: youpiEnvironment(),
    }).catch(error => console.error('YouPI payment created but audit logging failed', error));

    return json(200, {
      orderId,
      paymentId: created.paymentId,
      checkoutUrl: created.checkoutUrl,
      amount: amountPaise / 100,
      currency: 'INR',
      environment: youpiEnvironment(),
    });
  } catch (error) {
    console.error('youpi-create-order', error);
    if (orderId && paymentRef) {
      await paymentRef.set({
        status: gatewayRequestStarted ? 'CREATE_UNKNOWN' : 'FAILED',
        providerOutcomeUnknown: gatewayRequestStarted,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true }).catch(() => {});
      if (lockRef) {
        await lockRef.set({
          status: gatewayRequestStarted ? 'create_unknown' : 'failed',
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true }).catch(() => {});
      }
      if (gatewayRequestStarted) {
        return json(503, { error: 'YouPI did not return a confirmed checkout response. Do not create another payment yet; contact BFS support to check this order.' });
      }
    }
    return json(errorStatus(error), { error: error.message || 'Could not start YouPI checkout.' });
  }
};
