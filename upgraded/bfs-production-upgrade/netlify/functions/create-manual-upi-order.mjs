import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { audit } from './shared/audit.mjs';
import { json, parseJson, badRequest, methodNotAllowed } from './shared/http.mjs';
import {
  isManualUpiConfigured, createManualUpiOrderId, buildManualUpiUri, manualUpiShareUrl, parseINRAmountToPaise,
} from './shared/manual-upi.mjs';

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const user = await requireUser(request, ['applicant']);
    await rateLimit(user, 'manual-upi-create-order', 5, 10 * 60 * 1000);
    if (!isManualUpiConfigured()) return json(503, { error: 'Direct UPI is not configured yet. Please choose another payment method.' });

    const body = await parseJson(request);
    const applicationId = String(body?.applicationId || '');
    if (!/^[A-Za-z0-9_-]{10,80}$/.test(applicationId)) return badRequest('Invalid application ID.');
    const appRef = db.collection('agentApplications').doc(applicationId);
    const appSnap = await appRef.get();
    if (!appSnap.exists || appSnap.data().uid !== user.uid) return badRequest('Application not found.', 404);
    const app = appSnap.data();

    if (app.paymentRequired === false || app.status !== 'payment_pending') {
      return badRequest('This application is not awaiting a registration payment.', 409);
    }
    const amount = Number(app.registrationFee);
    const amountPaise = parseINRAmountToPaise(amount);
    if (!Number.isFinite(amount) || amount < 1 || amount > 10000 || !Number.isSafeInteger(amountPaise)) {
      return json(500, { error: 'Application fee configuration is invalid. Contact BFS support.' });
    }

    if (app.currentOrderId) {
      const existingRef = db.collection('payments').doc(String(app.currentOrderId));
      const existingSnap = await existingRef.get();
      if (existingSnap.exists) {
        const existing = existingSnap.data();
        if (existing.provider === 'manual_upi' && existing.uid === user.uid &&
            ['PENDING', 'PENDING_REVIEW'].includes(String(existing.status || ''))) {
          return json(200, {
            orderId: existing.orderId || app.currentOrderId,
            shareUrl: existing.shareUrl,
            amount: existing.amount,
            status: existing.status,
          });
        }
        if (['SUCCESS', 'DUPLICATE_PAID'].includes(String(existing.status || ''))) {
          return badRequest('This application already has a confirmed payment.', 409);
        }
        if (['CREATING', 'CREATE_UNKNOWN', 'PENDING', 'PENDING_REVIEW'].includes(String(existing.status || ''))) {
          return badRequest('Another payment attempt is still active. Ask BFS support to resolve it before starting another payment.', 409);
        }
      }
    }

    const orderId = createManualUpiOrderId();
    const amountPaiseExact = amountPaise;
    const upiVpa = String(process.env.BFS_UPI_VPA).trim();
    const upiName = String(process.env.BFS_UPI_NAME).trim();
    const upiUri = buildManualUpiUri({
      vpa: upiVpa,
      payeeName: upiName,
      amountPaise: amountPaiseExact,
      orderId,
      note: 'BFS registration fee ' + applicationId,
    });
    const shareUrl = manualUpiShareUrl(request, orderId);
    const paymentRef = db.collection('payments').doc(orderId);
    const lockRef = db.collection('paymentOrderLocks').doc(applicationId);
    const now = Date.now();

    await db.runTransaction(async tx => {
      const [fresh, lockSnap] = await Promise.all([tx.get(appRef), tx.get(lockRef)]);
      if (!fresh.exists || fresh.data().uid !== user.uid || fresh.data().status !== 'payment_pending') {
        throw Object.assign(new Error('Application is no longer in a payable state.'), { status: 409 });
      }
      const lock = lockSnap.exists ? lockSnap.data() : {};
      if (['creating', 'pending', 'create_unknown'].includes(String(lock.status || ''))) {
        throw Object.assign(new Error('A payment attempt is already being prepared or is awaiting payment. Refresh the applicant portal before trying again.'), { status: 409 });
      }
      const currentOrderId = String(fresh.data().currentOrderId || '');
      if (currentOrderId) {
        const currentPaymentSnap = await tx.get(db.collection('payments').doc(currentOrderId));
        if (currentPaymentSnap.exists &&
            ['CREATING', 'CREATE_UNKNOWN', 'PENDING', 'PENDING_REVIEW', 'SUCCESS', 'DUPLICATE_PAID'].includes(String(currentPaymentSnap.data().status || ''))) {
          throw Object.assign(new Error('Another payment attempt is still active or already received. Resolve it before creating a second payment.'), { status: 409 });
        }
      }
      tx.create(paymentRef, {
        orderId,
        provider: 'manual_upi',
        environment: 'manual',
        targetType: 'application',
        targetId: applicationId,
        applicationId,
        uid: user.uid,
        amount,
        amountPaise: amountPaiseExact,
        expectedAmount: amount,
        currency: 'INR',
        status: 'PENDING',
        upiVpa,
        upiPayeeName: upiName,
        upiUri,
        shareUrl,
        createdAt: FieldValue.serverTimestamp(),
        createdAtMs: now,
        expiresAtMs: now + 24 * 60 * 60 * 1000,
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.set(lockRef, {
        applicationId,
        uid: user.uid,
        orderId,
        provider: 'manual_upi',
        status: 'pending',
        createdAtMs: now,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      tx.update(appRef, {
        currentOrderId: orderId,
        paymentProvider: 'manual_upi',
        manualUpiPayment: {
          orderId,
          status: 'PENDING',
          shareUrl,
          expectedAmount: amount,
          createdAt: FieldValue.serverTimestamp(),
        },
        updatedAt: FieldValue.serverTimestamp(),
      });
    });

    try {
      await audit(user, 'manual-upi.order-created', 'agentApplication', applicationId, { orderId, amount });
    } catch (auditError) {
      console.error('Manual UPI order created but audit logging failed', auditError);
    }

    return json(201, { orderId, shareUrl, amount, currency: 'INR', status: 'PENDING' });
  } catch (error) {
    console.error('create-manual-upi-order', error);
    return json(errorStatus(error), { error: error.message || 'Could not create a direct UPI payment link.' });
  }
};
