import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, getApplicationForUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { audit } from './shared/audit.mjs';
import { json, parseJson, badRequest, methodNotAllowed } from './shared/http.mjs';
import {
  isManualUpiConfigured, createManualUpiOrderId, buildManualUpiUri, manualUpiShareUrl, parseINRAmountToPaise,
} from './shared/manual-upi.mjs';

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const admin = await requireUser(request, ['admin']);
    await rateLimit(admin, 'admin-create-manual-upi-link', 25, 10 * 60 * 1000);
    if (!isManualUpiConfigured()) return json(503, { error: 'Direct UPI is not configured. Add BFS_UPI_VPA and BFS_UPI_NAME in Netlify.' });

    const body = await parseJson(request);
    const targetType = String(body?.targetType || '');
    const targetId = String(body?.targetId || '').trim();
    if (!['application', 'lead'].includes(targetType)) return badRequest('Choose an agent application or customer lead.');
    if (!/^[A-Za-z0-9_-]{10,80}$/.test(targetId)) return badRequest('Enter a valid record ID.');

    let targetRef;
    let target;
    let amount;
    if (targetType === 'application') {
      const found = await getApplicationForUser(admin, targetId, 'payments.attach_external');
      targetRef = found.ref;
      target = found.application;
      if (target.paymentRequired === false || target.status !== 'payment_pending') {
        return badRequest('This application is not awaiting a registration payment.', 409);
      }
      amount = Number(target.registrationFee);
    } else {
      const found = await getLeadForUser(admin, targetId, 'payments.attach_external');
      targetRef = found.ref;
      target = found.lead;
      amount = Number(body?.expectedAmount);
      const existing = target.externalPayment || null;
      if (existing && ['PENDING', 'PARTIAL', 'PAID', 'PENDING_REVIEW'].includes(String(existing.status || '').toUpperCase())) {
        return badRequest('This lead already has an active or paid external payment. Resolve it before creating another link.', 409);
      }
    }

    const amountPaise = parseINRAmountToPaise(amount);
    if (!Number.isFinite(amount) || amount < 1 || amount > 100000 || !Number.isSafeInteger(amountPaise)) {
      return badRequest('Expected amount must be between ₹1 and ₹1,00,000.');
    }

    if (targetType === 'application') {
      const priorId = String(target.currentOrderId || '');
      if (priorId) {
        const prior = await db.collection('payments').doc(priorId).get();
        if (prior.exists && ['CREATING', 'CREATE_UNKNOWN', 'PENDING', 'PENDING_REVIEW', 'SUCCESS'].includes(String(prior.data().status || ''))) {
          return badRequest('An active or paid payment attempt already exists for this application. Resolve it before creating another link.', 409);
        }
      }
    }

    const orderId = createManualUpiOrderId();
    const upiVpa = String(process.env.BFS_UPI_VPA).trim();
    const upiName = String(process.env.BFS_UPI_NAME).trim();
    const upiUri = buildManualUpiUri({
      vpa: upiVpa,
      payeeName: upiName,
      amountPaise,
      orderId,
      note: (targetType === 'application' ? 'BFS application ' : 'BFS customer payment ') + targetId,
    });
    const shareUrl = manualUpiShareUrl(request, orderId);
    const paymentRef = db.collection('payments').doc(orderId);
    const now = Date.now();

    await db.runTransaction(async tx => {
      const fresh = await tx.get(targetRef);
      if (!fresh.exists) throw Object.assign(new Error('The selected record no longer exists.'), { status: 404 });
      const freshData = fresh.data();
      if (targetType === 'application') {
        if (freshData.status !== 'payment_pending' || freshData.paymentRequired === false) {
          throw Object.assign(new Error('This application is no longer awaiting payment.'), { status: 409 });
        }
        const currentOrderId = String(freshData.currentOrderId || '');
        if (currentOrderId) {
          const currentPaymentSnap = await tx.get(db.collection('payments').doc(currentOrderId));
          if (currentPaymentSnap.exists &&
              ['CREATING', 'CREATE_UNKNOWN', 'PENDING', 'PENDING_REVIEW', 'SUCCESS'].includes(String(currentPaymentSnap.data().status || ''))) {
            throw Object.assign(new Error('An active or paid payment attempt already exists.'), { status: 409 });
          }
        }
      } else {
        const existing = freshData.externalPayment || null;
        if (existing && ['PENDING', 'PARTIAL', 'PAID', 'PENDING_REVIEW'].includes(String(existing.status || '').toUpperCase())) {
          throw Object.assign(new Error('This lead already has an active or paid external payment.'), { status: 409 });
        }
      }

      tx.create(paymentRef, {
        orderId,
        provider: 'manual_upi',
        environment: 'manual',
        targetType,
        targetId,
        ...(targetType === 'application' ? { applicationId: targetId, uid: target.uid || null } : { leadId: targetId }),
        amount,
        amountPaise,
        expectedAmount: amount,
        currency: 'INR',
        status: 'PENDING',
        upiVpa,
        upiPayeeName: upiName,
        upiUri,
        shareUrl,
        createdByUid: admin.uid,
        createdByEmail: admin.email || '',
        createdAt: FieldValue.serverTimestamp(),
        createdAtMs: now,
        expiresAtMs: now + 24 * 60 * 60 * 1000,
        updatedAt: FieldValue.serverTimestamp(),
      });

      if (targetType === 'application') {
        tx.update(targetRef, {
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
      } else {
        tx.update(targetRef, {
          externalPayment: {
            provider: 'manual_upi',
            orderId,
            status: 'PENDING',
            linkStatus: 'ACTIVE',
            linkAmount: amount,
            expectedAmount: amount,
            amountPaid: 0,
            amountComparison: 'UNDERPAID',
            paymentUrl: shareUrl,
            lastSyncedAt: FieldValue.serverTimestamp(),
          },
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
    });

    await audit(admin, 'manual-upi.payment-link-created', targetType === 'application' ? 'agentApplication' : 'lead', targetId, {
      orderId, amount, currency: 'INR',
    }).catch(error => console.error('Manual UPI link created but audit logging failed', error));

    return json(201, {
      orderId,
      targetType,
      targetId,
      expectedAmount: amount,
      currency: 'INR',
      status: 'PENDING',
      shareUrl,
      upiVpa,
      upiUri,
    });
  } catch (error) {
    console.error('admin-create-manual-upi-link', error);
    return json(errorStatus(error), { error: error.message || 'Could not create a UPI payment link.' });
  }
};
