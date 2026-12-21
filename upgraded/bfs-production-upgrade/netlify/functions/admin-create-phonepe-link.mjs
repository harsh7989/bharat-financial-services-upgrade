import { randomUUID } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { audit } from './shared/audit.mjs';
import { json, parseJson, badRequest, methodNotAllowed } from './shared/http.mjs';
import { createPhonePeCheckout, phonePeConfigured, phonePeEnvironment } from './shared/phonepe.mjs';
import { parseINRAmountToPaise } from './shared/manual-upi.mjs';

function publicOrigin() {
  const configured = String(process.env.BFS_PUBLIC_ORIGIN || process.env.APP_ORIGIN || '').trim();
  if (!configured) throw Object.assign(new Error('Set BFS_PUBLIC_ORIGIN in Netlify before creating PhonePe payment links.'), { status: 503 });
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
  let orderId = null;
  let paymentRef = null;
  let providerRequestStarted = false;
  try {
    const admin = await requireUser(request, ['admin']);
    await rateLimit(admin, 'admin-create-phonepe-link', 20, 10 * 60 * 1000);
    if (!phonePeConfigured()) {
      return json(503, { error: 'PhonePe PG is not configured. Complete merchant onboarding and add the server-side PhonePe credentials in Netlify first.' });
    }

    const body = await parseJson(request);
    const leadId = String(body?.leadId || '').trim();
    const expectedAmountPaise = parseINRAmountToPaise(body?.expectedAmount);
    if (!leadId) return badRequest('Enter a customer lead ID.');
    if (!expectedAmountPaise || expectedAmountPaise < 100 || expectedAmountPaise > 10000000) {
      return badRequest('Enter an amount between ₹1.00 and ₹1,00,000.00 with no more than two decimal places.');
    }
    const canonicalOrigin = publicOrigin();

    const { ref: leadRef, lead } = await getLeadForUser(admin, leadId, 'payments.attach_external');
    const existing = lead.externalPayment || {};
    if (['CREATING','CREATE_UNKNOWN','PENDING','PENDING_REVIEW','PARTIAL','PAID'].includes(String(existing.status || '').toUpperCase()) &&
        String(existing.linkStatus || '').toUpperCase() !== 'EXPIRED') {
      return badRequest('This lead already has an active or paid payment request. Resolve it before creating another payment link.', 409);
    }

    orderId = 'bfspp_' + randomUUID().replaceAll('-', '');
    paymentRef = db.collection('payments').doc(orderId);
    const lockRef = db.collection('leadPaymentOrderLocks').doc(leadId);
    const amount = expectedAmountPaise / 100;
    const now = Date.now();

    await db.runTransaction(async tx => {
      const [freshLead, lockSnap] = await Promise.all([tx.get(leadRef), tx.get(lockRef)]);
      if (!freshLead.exists) throw Object.assign(new Error('Customer lead not found.'), { status: 404 });
      const fresh = freshLead.data();
      const current = fresh.externalPayment || {};
      if (['CREATING','CREATE_UNKNOWN','PENDING','PENDING_REVIEW','PARTIAL','PAID'].includes(String(current.status || '').toUpperCase()) &&
          String(current.linkStatus || '').toUpperCase() !== 'EXPIRED') {
        throw Object.assign(new Error('This lead already has an active or paid payment request.'), { status: 409 });
      }
      const lock = lockSnap.exists ? lockSnap.data() : {};
      if (['creating','pending','create_unknown'].includes(String(lock.status || ''))) {
        const lockedOrderId = String(lock.orderId || '');
        const lockedPayment = lockedOrderId ? await tx.get(db.collection('payments').doc(lockedOrderId)) : null;
        const lockedStatus = lockedPayment?.exists ? String(lockedPayment.data().status || 'UNKNOWN') : 'UNKNOWN';
        if (!['FAILED','EXPIRED','CANCELLED','REJECTED'].includes(lockedStatus)) {
          throw Object.assign(new Error('A previous PhonePe request is still active or unresolved. Check its status before creating another link.'), { status: 409 });
        }
      }

      tx.create(paymentRef, {
        orderId,
        provider: 'phonepe',
        environment: phonePeEnvironment(),
        targetType: 'lead',
        targetId: leadId,
        leadId,
        createdByUid: admin.uid,
        createdByEmail: admin.email || '',
        amount,
        amountPaise: expectedAmountPaise,
        expectedAmount: amount,
        currency: 'INR',
        status: 'CREATING',
        createdAt: FieldValue.serverTimestamp(),
        createdAtMs: now,
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.set(lockRef, {
        leadId,
        orderId,
        provider: 'phonepe',
        status: 'creating',
        createdAtMs: now,
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.update(leadRef, {
        externalPayment: {
          provider: 'phonepe',
          orderId,
          status: 'CREATING',
          linkStatus: 'CREATING',
          linkAmount: amount,
          expectedAmount: amount,
          amountPaid: 0,
          amountComparison: 'UNDERPAID',
          paymentUrl: '',
          currency: 'INR',
          lastSyncedAt: FieldValue.serverTimestamp(),
        },
        updatedAt: FieldValue.serverTimestamp(),
      });
    });

    const redirectUrl = canonicalOrigin + '/payment-result?order_id=' + encodeURIComponent(orderId);
    providerRequestStarted = true;
    const created = await createPhonePeCheckout({
      merchantOrderId: orderId,
      amountPaise: expectedAmountPaise,
      redirectUrl,
      message: 'Bharat Financial Services customer payment',
      metaInfo: {
        udf1: leadId.slice(0, 40),
        udf2: 'BFS_CUSTOMER_LEAD',
        udf3: 'BFS_PHONEPE_LINK',
      },
    });

    await db.runTransaction(async tx => {
      const [freshPayment, freshLead] = await Promise.all([
        tx.get(paymentRef),
        tx.get(leadRef),
      ]);
      if (!freshPayment.exists || !freshLead.exists ||
          freshPayment.data().provider !== 'phonepe' ||
          freshPayment.data().targetType !== 'lead' ||
          freshPayment.data().targetId !== leadId) {
        throw new Error('The PhonePe payment or lead record changed while checkout was being created.');
      }
      tx.update(paymentRef, {
        status: 'PENDING',
        redirectUrl: created.redirectUrl,
        phonepeOrderId: created.orderId,
        providerOrderStatus: created.state || 'PENDING',
        expiresAt: created.expireAt || null,
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.update(leadRef, {
        externalPayment: {
          ...(freshLead.data().externalPayment || {}),
          provider: 'phonepe',
          orderId,
          status: 'PENDING',
          linkStatus: 'ACTIVE',
          linkAmount: amount,
          expectedAmount: amount,
          amountPaid: 0,
          amountComparison: 'UNDERPAID',
          paymentUrl: created.redirectUrl,
          currency: 'INR',
          phonepeOrderId: created.orderId,
          lastSyncedAt: FieldValue.serverTimestamp(),
        },
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.set(lockRef, {
        status: 'pending',
        phonepeOrderId: created.orderId,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    });

    await audit(admin, 'phonepe.customer-link-created', 'lead', leadId, {
      orderId, amount, environment: phonePeEnvironment(),
    }).catch(error => console.error('PhonePe lead link created but audit failed', error));

    return json(201, {
      orderId,
      leadId,
      provider: 'phonepe',
      redirectUrl: created.redirectUrl,
      expectedAmount: amount,
      currency: 'INR',
      environment: phonePeEnvironment(),
      status: 'PENDING',
    });
  } catch (error) {
    console.error('admin-create-phonepe-link', error);
    if (providerRequestStarted && orderId && paymentRef) {
      await paymentRef.set({
        status: 'CREATE_UNKNOWN',
        providerOutcomeUnknown: true,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true }).catch(() => {});
      const snap = await paymentRef.get().catch(() => null);
      const leadId = snap?.exists ? snap.data().leadId : null;
      if (leadId) {
        await db.collection('leads').doc(String(leadId)).set({
          externalPayment: {
            provider: 'phonepe',
            orderId,
            status: 'CREATE_UNKNOWN',
            linkStatus: 'PENDING',
            lastSyncedAt: FieldValue.serverTimestamp(),
          },
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true }).catch(() => {});
        await db.collection('leadPaymentOrderLocks').doc(String(leadId))
          .set({ status: 'create_unknown', updatedAt: FieldValue.serverTimestamp() }, { merge: true }).catch(() => {});
      }
      return json(503, { error: 'PhonePe did not return a confirmed checkout response. Do not create another payment yet; refresh the payment status or contact BFS support.' });
    }
    return json(errorStatus(error), { error: error.message || 'Could not create a PhonePe payment link.' });
  }
};
