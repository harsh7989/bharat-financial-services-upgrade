import { randomUUID } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { audit } from './shared/audit.mjs';
import { json, parseJson, badRequest, methodNotAllowed } from './shared/http.mjs';
import { createPhonePeCheckout, phonePeConfigured, phonePeEnvironment } from './shared/phonepe.mjs';
import { parseINRAmountToPaise } from './shared/manual-upi.mjs';

function baseOrigin() {
  const configured = String(process.env.BFS_PUBLIC_ORIGIN || process.env.APP_ORIGIN || '').trim();
  if (!configured) throw Object.assign(new Error('Set BFS_PUBLIC_ORIGIN in Netlify before enabling PhonePe checkout.'), { status: 503 });
  let parsed;
  try { parsed = new URL(configured); }
  catch { throw Object.assign(new Error('BFS_PUBLIC_ORIGIN is not a valid HTTPS origin.'), { status: 503 }); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw Object.assign(new Error('BFS_PUBLIC_ORIGIN must be a clean HTTPS origin without a path or credentials.'), { status: 503 });
  }
  return parsed.origin;
}

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  let paymentRef = null;
  let lockRef = null;
  let orderId = null;
  let providerRequestStarted = false;
  try {
    const user = await requireUser(request, ['applicant']);
    await rateLimit(user, 'phonepe-create-order', 4, 10 * 60 * 1000);
    if (!phonePeConfigured()) return json(503, { error: 'PhonePe checkout is not configured yet. Choose another available payment method.' });

    const body = await parseJson(request);
    const applicationId = String(body?.applicationId || '');
    if (!/^[A-Za-z0-9_-]{10,80}$/.test(applicationId)) return badRequest('Invalid application ID.');

    const appRef = db.collection('agentApplications').doc(applicationId);
    const appSnap = await appRef.get();
    if (!appSnap.exists || appSnap.data().uid !== user.uid) return badRequest('Application not found.', 404);
    const application = appSnap.data();
    if (application.paymentRequired === false || application.status !== 'payment_pending') {
      return badRequest('This application is not awaiting an online registration payment.', 409);
    }

    const amount = Number(application.registrationFee);
    const amountPaise = parseINRAmountToPaise(amount);
    if (!Number.isFinite(amount) || amount < 1 || amount > 10000 || !Number.isSafeInteger(amountPaise)) {
      return json(500, { error: 'Application fee configuration is invalid. Contact BFS support.' });
    }
    const canonicalOrigin = baseOrigin();

    if (application.currentOrderId) {
      const existingRef = db.collection('payments').doc(String(application.currentOrderId));
      const existingSnap = await existingRef.get();
      if (existingSnap.exists) {
        const existing = existingSnap.data();
        if (existing.provider === 'phonepe' && existing.uid === user.uid && existing.status === 'PENDING' && existing.redirectUrl) {
          return json(200, {
            orderId: existing.orderId || application.currentOrderId,
            redirectUrl: existing.redirectUrl,
            amount: existing.amount,
            currency: 'INR',
            mode: existing.environment,
          });
        }
        if (['SUCCESS', 'DUPLICATE_PAID'].includes(String(existing.status || ''))) {
          return badRequest('This application already has a confirmed payment.', 409);
        }
        if (['CREATING', 'CREATE_UNKNOWN', 'PENDING', 'PENDING_REVIEW'].includes(String(existing.status || ''))) {
          return badRequest('Another payment attempt is still active for this application. Ask the BFS team to resolve it before starting a second payment.', 409);
        }
      }
    }

    orderId = 'bfspp_' + randomUUID().replaceAll('-', '');
    paymentRef = db.collection('payments').doc(orderId);
    lockRef = db.collection('paymentOrderLocks').doc(applicationId);
    const now = Date.now();

    await db.runTransaction(async tx => {
      const [freshApp, lockSnap] = await Promise.all([tx.get(appRef), tx.get(lockRef)]);
      if (!freshApp.exists || freshApp.data().uid !== user.uid || freshApp.data().status !== 'payment_pending') {
        throw Object.assign(new Error('Application is no longer in a payable state.'), { status: 409 });
      }
      const lock = lockSnap.exists ? lockSnap.data() : {};
      if (['creating', 'pending', 'create_unknown'].includes(String(lock.status || ''))) {
        const lockedOrderId = String(lock.orderId || '');
        const lockedPayment = lockedOrderId
          ? await tx.get(db.collection('payments').doc(lockedOrderId))
          : null;
        const lockedStatus = lockedPayment?.exists
          ? String(lockedPayment.data().status || 'UNKNOWN')
          : 'UNKNOWN';
        if (!['FAILED', 'EXPIRED', 'CANCELLED', 'REJECTED'].includes(lockedStatus)) {
          throw Object.assign(new Error('Another PhonePe payment attempt is already being prepared or is awaiting a final provider status. Refresh the applicant portal before trying again.'), { status: 409 });
        }
      }
      tx.create(paymentRef, {
        orderId,
        applicationId,
        uid: user.uid,
        provider: 'phonepe',
        environment: phonePeEnvironment(),
        amount,
        amountPaise,
        currency: 'INR',
        status: 'CREATING',
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.update(appRef, {
        currentOrderId: orderId,
        paymentProvider: 'phonepe',
        registrationFee: amount,
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.set(lockRef, {
        applicationId,
        uid: user.uid,
        orderId,
        provider: 'phonepe',
        status: 'creating',
        createdAtMs: now,
        updatedAt: FieldValue.serverTimestamp(),
      });
    });

    const redirectUrl = canonicalOrigin + '/workspace/?payment_return=1&provider=phonepe&order_id=' + encodeURIComponent(orderId);
    providerRequestStarted = true;
    const created = await createPhonePeCheckout({
      merchantOrderId: orderId,
      amountPaise,
      redirectUrl,
      message: 'Bharat Financial Services agent application fee',
      metaInfo: {
        udf1: applicationId.slice(0, 40),
        udf2: user.uid.slice(0, 40),
        udf3: 'BFS_AGENT_APPLICATION',
      },
    });

    await paymentRef.update({
      status: 'PENDING',
      redirectUrl: created.redirectUrl,
      phonepeOrderId: created.orderId,
      providerOrderStatus: created.state || 'PENDING',
      expiresAt: created.expireAt || null,
      providerRequestStartedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    await lockRef.set({
      status: 'pending',
      phonepeOrderId: created.orderId,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });

    try {
      await audit(user, 'phonepe.order-created', 'payment', orderId, {
        applicationId, amount, environment: phonePeEnvironment(),
      });
    } catch (auditError) {
      console.error('PhonePe payment created but audit logging failed', auditError);
    }

    return json(200, {
      orderId,
      redirectUrl: created.redirectUrl,
      amount,
      currency: 'INR',
      mode: phonePeEnvironment(),
    });
  } catch (error) {
    console.error('phonepe-create-order', error);
    if (providerRequestStarted && paymentRef) {
      await paymentRef.set({
        status: 'CREATE_UNKNOWN',
        providerOutcomeUnknown: true,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true }).catch(() => {});
      if (lockRef) {
        await lockRef.set({ status: 'create_unknown', updatedAt: FieldValue.serverTimestamp() }, { merge: true }).catch(() => {});
      }
      return json(503, { error: 'PhonePe did not return a confirmed checkout response. Do not create another payment; contact BFS support to check this order.' });
    }
    return json(errorStatus(error), { error: error.message || 'Could not start PhonePe checkout.' });
  }
};
