import { randomUUID, createHash } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { audit } from './shared/audit.mjs';
import { normalizeAgentType, agentTypeLabel, registrationFeeFromSettings } from './shared/agent-types.mjs';
import { json, parseJson, badRequest, methodNotAllowed } from './shared/http.mjs';

function cashfreeEnvironment() {
  return process.env.CASHFREE_ENV === 'production' ? 'production' : 'sandbox';
}
function cashfreeBase() {
  return cashfreeEnvironment() === 'production'
    ? 'https://api.cashfree.com/pg'
    : 'https://sandbox.cashfree.com/pg';
}
function deterministicIdempotencyKey(orderId) {
  const chars = createHash('sha256').update(orderId).digest('hex').slice(0, 32).split('');
  chars[12] = '5';
  chars[16] = ((parseInt(chars[16], 16) & 3) | 8).toString(16);
  const id = chars.join('');
  return `${id.slice(0,8)}-${id.slice(8,12)}-${id.slice(12,16)}-${id.slice(16,20)}-${id.slice(20)}`;
}
function buildProviderRequest(orderId, applicationId, amount, user, application, baseUrl) {
  return {
    order_id: orderId,
    order_amount: amount,
    order_currency: 'INR',
    customer_details: {
      customer_id: user.uid.slice(0, 50),
      customer_phone: application.mobile,
      customer_email: user.email,
    },
    order_note: `Bharat Financial Services ${agentTypeLabel(application.agentType)} application ${applicationId}`,
    order_meta: {
      return_url: `${baseUrl}/workspace/?payment_return=1&application_id=${encodeURIComponent(applicationId)}`,
    },
  };
}
async function markProviderOutcomeUnknown(paymentRef, lockRef) {
  await Promise.all([
    paymentRef?.set({
      status: 'CREATE_UNKNOWN',
      providerOutcomeUnknown: true,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true }).catch(error =>
      console.error('Could not mark Cashfree payment outcome unknown', error)),
    lockRef?.set({
      status: 'create_unknown',
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true }).catch(error =>
      console.error('Could not update Cashfree creation lock', error)),
  ]);
}

export default async (request) => {
  if (request.method !== 'POST') return methodNotAllowed('POST');

  let lockRef = null;
  let paymentRef = null;
  let orderId = null;
  let providerOrderCreated = false;
  let providerRequestStarted = false;
  let providerMayHaveCreatedOrder = false;
  let paymentSessionId = null;
  let amount = null;
  let environment = cashfreeEnvironment();

  try {
    const user = await requireUser(request, ['applicant']);
    if (process.env.CASHFREE_ENABLED === 'false') {
      return json(503, { error: 'Cashfree checkout is temporarily disabled by the BFS administrator. Choose another available payment method.' });
    }
    await rateLimit(user, 'cashfree-order', 4, 10 * 60 * 1000);

    const body = await parseJson(request);
    const applicationId = String(body?.applicationId || '');
    if (!/^[A-Za-z0-9_-]{10,80}$/.test(applicationId)) {
      return badRequest('Invalid application ID.');
    }

    const appRef = db.collection('agentApplications').doc(applicationId);
    const appSnap = await appRef.get();
    if (!appSnap.exists || appSnap.data().uid !== user.uid) {
      return badRequest('Application not found.', 404);
    }

    const application = appSnap.data();
    if (application.externalPaymentLinkId &&
        ['PENDING', 'PARTIAL', 'PAID', 'DUPLICATE_PAID'].includes(String(application.externalPaymentStatus || ''))) {
      return badRequest('A Cashfree payment link is already associated with this application. Ask the administrator to sync or resolve that link before starting another checkout.', 409);
    }
    if ([
      'manual_verification_pending',
      'additional_information_requested',
      'payment_completed',
      'approved',
      'rejected',
    ].includes(application.status)) {
      return badRequest('This application has already been paid or reviewed.', 409);
    }

    let idempotencyKey;
    let providerRequest;
    let resumingExistingOrder = false;

    // Reuse an existing payable session, even if an older catch block
    // incorrectly marked its payment document FAILED after provider success.
    if (application.currentOrderId) {
      const existingRef = db.collection('payments').doc(application.currentOrderId);
      const existingSnap = await existingRef.get();
      const existing = existingSnap.exists ? existingSnap.data() : null;

      if (existing?.status === 'SUCCESS' || existing?.status === 'DUPLICATE_PAID') {
        return badRequest('This application already has a confirmed payment.', 409);
      }

      if (existing?.paymentSessionId) {
        if (existing.status !== 'PENDING') {
          await existingRef.update({
            status: 'PENDING',
            updatedAt: FieldValue.serverTimestamp(),
          }).catch(error => console.error('Could not repair existing pending payment status', error));
        }
        return json(200, {
          orderId: existing.orderId || application.currentOrderId,
          paymentSessionId: existing.paymentSessionId,
          amount: existing.amount,
          currency: 'INR',
          mode: existing.environment === 'production' ? 'production' : 'sandbox',
        });
      }

      // An uncertain/unfinished order is retried with the same order ID,
      // same persisted request body, and same deterministic idempotency key.
      if (existing && ['CREATING', 'CREATE_UNKNOWN', 'PENDING'].includes(existing.status)) {
        orderId = existing.orderId || application.currentOrderId;
        paymentRef = existingRef;
        resumingExistingOrder = true;
        providerMayHaveCreatedOrder = true;
        amount = Number(existing.amount);
        environment = existing.environment || environment;

        if (environment !== cashfreeEnvironment()) {
          return badRequest('A payment order exists in a different Cashfree environment. Please contact support.', 409);
        }
        if (!Number.isFinite(amount) || amount < 1 || amount > 10000) {
          return badRequest('Existing payment amount is invalid. Please contact support.', 500);
        }

        idempotencyKey = existing.idempotencyKey || deterministicIdempotencyKey(orderId);
        const baseUrl = (process.env.APP_ORIGIN || new URL(request.url).origin).replace(/\/$/, '');
        providerRequest = existing.providerRequest ||
          buildProviderRequest(orderId, applicationId, amount, user, application, baseUrl);
      }
    }

    if (!process.env.CASHFREE_CLIENT_ID || !process.env.CASHFREE_CLIENT_SECRET) {
      return json(503, { error: 'Cashfree server credentials have not been configured.' });
    }

    if (!resumingExistingOrder) {
      const setting = await db.collection('settings').doc('registration').get();
      const agentType = normalizeAgentType(application.agentType);
      amount = Number(application.registrationFee ?? registrationFeeFromSettings(setting.data() || {}, agentType));
      if (application.paymentRequired === false || amount === 0) {
        return badRequest('This agent application does not require an online registration payment.', 409);
      }
      if (!Number.isFinite(amount) || amount < 1 || amount > 10000) {
        return badRequest('Application fee configuration is invalid.', 500);
      }

      orderId = `bfs_${applicationId.slice(0, 12)}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
      idempotencyKey = deterministicIdempotencyKey(orderId);
      const baseUrl = (process.env.APP_ORIGIN || new URL(request.url).origin).replace(/\/$/, '');
      providerRequest = buildProviderRequest(orderId, applicationId, amount, user, application, baseUrl);
      paymentRef = db.collection('payments').doc(orderId);
    }

    lockRef = db.collection('paymentOrderLocks').doc(applicationId);
    const now = Date.now();

    await db.runTransaction(async tx => {
      const snap = await tx.get(lockRef);
      const lock = snap.exists ? snap.data() : {};
      if (
        lock.status === 'creating' &&
        now - Number(lock.createdAtMs || now) < 90 * 1000
      ) {
        throw Object.assign(
          new Error('A payment order is already being prepared. Please wait a moment and retry.'),
          { status: 409 }
        );
      }
      tx.set(lockRef, {
        applicationId,
        uid: user.uid,
        orderId,
        status: 'creating',
        createdAtMs: now,
        updatedAt: FieldValue.serverTimestamp(),
      });
    });

    if (resumingExistingOrder) {
      await paymentRef.update({
        idempotencyKey,
        providerRequest,
        status: 'CREATE_UNKNOWN',
        updatedAt: FieldValue.serverTimestamp(),
      });
    } else {
      await paymentRef.create({
        orderId,
        applicationId,
        uid: user.uid,
        amount,
        currency: 'INR',
        status: 'CREATING',
        provider: 'cashfree',
        environment,
        idempotencyKey,
        providerRequest,
        createdAt: FieldValue.serverTimestamp(),
      });
      await appRef.update({
        currentOrderId: orderId,
        registrationFee: amount,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    providerRequestStarted = true;
    providerMayHaveCreatedOrder = true;

    let response;
    try {
      response = await fetch(`${cashfreeBase()}/orders`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-version': process.env.CASHFREE_API_VERSION || '2023-08-01',
          'x-client-id': process.env.CASHFREE_CLIENT_ID,
          'x-client-secret': process.env.CASHFREE_CLIENT_SECRET,
          'x-idempotency-key': idempotencyKey,
        },
        body: JSON.stringify(providerRequest),
      });
    } catch (networkError) {
      console.error('Cashfree create-order result is uncertain; retaining order for idempotent retry', networkError);
      await markProviderOutcomeUnknown(paymentRef, lockRef);
      return json(503, {
        error: 'We could not confirm the payment order yet. Please retry; the same order will be checked again.',
      });
    }

    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.payment_session_id) {
      console.error('Cashfree order creation response', response.status, result);

      // A conflict, throttling response, server error, or missing session may
      // be an ambiguous provider result. Preserve the order and retry same ID/key.
      if (response.status >= 500 || [408, 409, 429].includes(response.status) || response.ok) {
        await markProviderOutcomeUnknown(paymentRef, lockRef);
        return json(503, {
          error: 'We could not confirm the payment order yet. Please retry; the same order will be checked again.',
        });
      }

      await paymentRef.update({
        status: 'FAILED',
        providerErrorCode: result.code || null,
        updatedAt: FieldValue.serverTimestamp(),
      });
      await lockRef.set({
        status: 'failed',
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      providerMayHaveCreatedOrder = false;
      return json(502, { error: 'Cashfree could not create the payment order. Please retry.' });
    }

    // Provider success is the critical boundary: never downgrade this order.
    providerOrderCreated = true;
    paymentSessionId = result.payment_session_id;

    const pendingUpdate = {
      status: 'PENDING',
      paymentSessionId,
      cashfreeCfOrderId: result.cf_order_id || null,
      providerRequest: FieldValue.delete(),
      providerOutcomeUnknown: false,
      updatedAt: FieldValue.serverTimestamp(),
    };

    let paymentSaved = false;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await paymentRef.update(pendingUpdate);
        paymentSaved = true;
        break;
      } catch (error) {
        console.error(`Cashfree PENDING payment update failed (attempt ${attempt}/2)`, error);
      }
    }
    if (!paymentSaved) {
      console.error('Cashfree order is payable but payment document update failed twice; retaining provider response.');
    }

    try {
      await lockRef.set({
        status: 'pending',
        paymentSessionId,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    } catch (error) {
      console.error('Non-fatal Cashfree payment lock update failure', error);
    }

    try {
      await audit(user, 'cashfree.order-created', 'payment', orderId, {
        applicationId, amount, environment,
      });
    } catch (error) {
      console.error('Non-fatal Cashfree order audit failure', error);
    }

    return json(200, {
      orderId,
      paymentSessionId,
      amount,
      currency: 'INR',
      mode: environment,
    });
  } catch (error) {
    console.error('cashfree-create-order', error);

    if (error?.status === 409) {
      return json(409, { error: error.message });
    }

    if (providerOrderCreated && paymentSessionId) {
      return json(200, { orderId, paymentSessionId, amount, currency: 'INR', mode: environment });
    }

    if (providerMayHaveCreatedOrder || providerRequestStarted) {
      if (paymentRef && lockRef) await markProviderOutcomeUnknown(paymentRef, lockRef);
      return json(503, {
        error: 'We could not confirm the payment order yet. Please retry; the same order will be checked again.',
      });
    }

    if (lockRef) {
      await lockRef.set({
        status: 'failed',
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true }).catch(() => {});
    }
    if (paymentRef) {
      await paymentRef.set({
        status: 'FAILED',
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true }).catch(() => {});
    }
    return json(errorStatus(error), { error: error.message || 'Could not start payment.' });
  }
};
