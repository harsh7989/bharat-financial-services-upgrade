import { randomUUID } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, getApplicationForUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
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
  let orderId = null;
  let paymentRef = null;
  let providerRequestStarted = false;
  let targetRef = null;
  let targetType = '';
  let targetId = '';
  try {
    const admin = await requireUser(request, ['admin']);
    await rateLimit(admin, 'admin-create-youpi-link', 20, 10 * 60 * 1000);
    if (!youpiConfigured()) return json(503, { error: 'YouPI PG is not configured in Netlify.' });

    const body = await parseJson(request);
    targetType = String(body?.targetType || '');
    targetId = String(body?.targetId || '').trim();
    if (!['application', 'lead'].includes(targetType)) return badRequest('Choose an application or customer lead.');
    if (!/^[A-Za-z0-9_-]{10,80}$/.test(targetId)) return badRequest('Enter a valid record ID.');

    let target;
    let amountPaise;
    if (targetType === 'application') {
      const found = await getApplicationForUser(admin, targetId, 'payments.attach_external');
      targetRef = found.ref;
      target = found.application;
      if (target.status !== 'payment_pending' || target.paymentRequired === false) {
        return badRequest('This application is not awaiting a registration payment.', 409);
      }
      amountPaise = parseINRAmountToPaise(target.registrationFee);
    } else {
      const found = await getLeadForUser(admin, targetId, 'payments.attach_external');
      targetRef = found.ref;
      target = found.lead;
      amountPaise = parseINRAmountToPaise(body?.expectedAmount);
      const existing = target.externalPayment || {};
      if (['CREATING', 'CREATE_UNKNOWN', 'PENDING', 'OBSERVED_SUCCESS', 'MANUAL_REVIEW', 'PAID', 'PARTIAL'].includes(String(existing.status || '').toUpperCase())) {
        return badRequest('This lead already has an active or paid payment request. Resolve it before creating another.', 409);
      }
    }

    if (!amountPaise || amountPaise < 100 || amountPaise > 100000000) {
      return badRequest('Expected amount must be between ₹1 and ₹10,00,000.');
    }

    if (targetType === 'application') {
      const currentId = String(target.currentOrderId || '');
      if (currentId) {
        const currentSnap = await db.collection('payments').doc(currentId).get();
        if (currentSnap.exists && ['CREATING', 'CREATE_UNKNOWN', 'PENDING', 'OBSERVED_SUCCESS', 'MANUAL_REVIEW', 'RECONCILED'].includes(String(currentSnap.data().status || ''))) {
          return badRequest('An active or reconciled payment already exists for this application.', 409);
        }
      }
    }

    orderId = 'bfsyp_' + randomUUID().replaceAll('-', '');
    paymentRef = db.collection('payments').doc(orderId);
    const returnUrl = publicOrigin() + '/payment-result?provider=youpi&order_id=' + encodeURIComponent(orderId);

    await db.runTransaction(async tx => {
      const freshTarget = await tx.get(targetRef);
      if (!freshTarget.exists) throw Object.assign(new Error('The selected record no longer exists.'), { status: 404 });
      const fresh = freshTarget.data();
      if (targetType === 'application') {
        if (fresh.status !== 'payment_pending' || fresh.paymentRequired === false) {
          throw Object.assign(new Error('This application is no longer awaiting payment.'), { status: 409 });
        }
        const currentId = String(fresh.currentOrderId || '');
        if (currentId) {
          const prior = await tx.get(db.collection('payments').doc(currentId));
          if (prior.exists && ['CREATING', 'CREATE_UNKNOWN', 'PENDING', 'OBSERVED_SUCCESS', 'MANUAL_REVIEW', 'RECONCILED'].includes(String(prior.data().status || ''))) {
            throw Object.assign(new Error('An active or reconciled payment already exists for this application.'), { status: 409 });
          }
        }
        tx.update(targetRef, {
          currentOrderId: orderId,
          paymentProvider: 'youpi',
          youpiPayment: { orderId, status: 'CREATING', expectedAmount: amountPaise / 100 },
          updatedAt: FieldValue.serverTimestamp(),
        });
      } else {
        const ext = fresh.externalPayment || {};
        if (['CREATING', 'CREATE_UNKNOWN', 'PENDING', 'OBSERVED_SUCCESS', 'MANUAL_REVIEW', 'PAID', 'PARTIAL'].includes(String(ext.status || '').toUpperCase())) {
          throw Object.assign(new Error('This lead already has an active or paid payment request.'), { status: 409 });
        }
        tx.update(targetRef, {
          externalPayment: {
            provider: 'youpi', orderId, status: 'CREATING', linkStatus: 'CREATING',
            linkAmount: amountPaise / 100, expectedAmount: amountPaise / 100,
            amountPaid: 0, amountComparison: 'UNDERPAID', currency: 'INR',
            paymentUrl: '', lastSyncedAt: FieldValue.serverTimestamp(),
          },
          updatedAt: FieldValue.serverTimestamp(),
        });
      }

      tx.create(paymentRef, {
        orderId,
        provider: 'youpi',
        environment: youpiEnvironment(),
        targetType,
        targetId,
        ...(targetType === 'application'
          ? { applicationId: targetId, uid: target.uid || null }
          : { leadId: targetId }),
        createdByUid: admin.uid,
        createdByEmail: admin.email || '',
        amount: amountPaise / 100,
        amountPaise,
        currency: 'INR',
        status: 'CREATING',
        createdAt: FieldValue.serverTimestamp(),
        createdAtMs: Date.now(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    });

    providerRequestStarted = true;
    const created = await createYoupiPayment({
      orderId,
      amountPaise,
      returnUrl,
      description: targetType === 'application' ? 'BFS agent application fee' : 'BFS customer loan service payment',
      customer: { name: target.fullName || target.customerName, email: target.email || target.customerEmail, phoneNumber: target.mobile || target.phone },
      metadata: targetType === 'application'
        ? { bfsApplicationId: targetId, agentType: target.agentType || 'csc' }
        : { bfsLeadId: targetId, paymentCategory: 'CUSTOMER_LEAD' },
    });

    await db.runTransaction(async tx => {
      const [freshPayment, freshTarget] = await Promise.all([tx.get(paymentRef), tx.get(targetRef)]);
      if (!freshPayment.exists || !freshTarget.exists || freshPayment.data().provider !== 'youpi') {
        throw new Error('The BFS payment or target record changed while YouPI checkout was being created.');
      }
      tx.update(paymentRef, {
        status: 'PENDING',
        youpiPaymentId: created.paymentId,
        checkoutUrl: created.checkoutUrl,
        providerInitialStatus: created.status,
        queuePosition: created.queuePosition,
        updatedAt: FieldValue.serverTimestamp(),
      });
      if (targetType === 'application') {
        tx.update(targetRef, {
          youpiPayment: {
            ...(freshTarget.data().youpiPayment || {}),
            orderId,
            paymentId: created.paymentId,
            status: 'PENDING',
            checkoutUrl: created.checkoutUrl,
            expectedAmount: amountPaise / 100,
            updatedAt: FieldValue.serverTimestamp(),
          },
          updatedAt: FieldValue.serverTimestamp(),
        });
      } else {
        tx.update(targetRef, {
          externalPayment: {
            ...(freshTarget.data().externalPayment || {}),
            provider: 'youpi', orderId, status: 'PENDING', linkStatus: 'ACTIVE',
            linkAmount: amountPaise / 100, expectedAmount: amountPaise / 100,
            amountPaid: 0, amountComparison: 'UNDERPAID',
            paymentUrl: created.checkoutUrl, youpiPaymentId: created.paymentId,
            currency: 'INR', lastSyncedAt: FieldValue.serverTimestamp(),
          },
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
    });

    await audit(admin, 'youpi.payment-link-created', targetType === 'application' ? 'agentApplication' : 'lead', targetId, {
      orderId, amount: amountPaise / 100, environment: youpiEnvironment(),
    }).catch(error => console.error('YouPI link created but audit logging failed', error));

    return json(201, {
      orderId, paymentId: created.paymentId, targetType, targetId,
      expectedAmount: amountPaise / 100, currency: 'INR',
      status: 'PENDING', checkoutUrl: created.checkoutUrl,
      environment: youpiEnvironment(),
    });
  } catch (error) {
    console.error('admin-create-youpi-link', error);
    if (providerRequestStarted && orderId && paymentRef) {
      await paymentRef.set({
        status: 'CREATE_UNKNOWN',
        providerOutcomeUnknown: true,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true }).catch(() => {});
      if (targetRef && targetType === 'lead') {
        await targetRef.set({
          externalPayment: { provider: 'youpi', orderId, status: 'CREATE_UNKNOWN', linkStatus: 'PENDING' },
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true }).catch(() => {});
      }
      return json(503, { error: 'YouPI did not return a confirmed checkout response. Do not create another payment yet; check the payment in YouPI and contact BFS support.' });
    }
    return json(errorStatus(error), { error: error.message || 'Could not create a YouPI payment link.' });
  }
};
