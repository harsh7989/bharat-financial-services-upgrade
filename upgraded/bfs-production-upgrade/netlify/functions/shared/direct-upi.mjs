import { db, FieldValue } from './admin.mjs';
import { sendEmail } from './email.mjs';
import {
  PAID_APPLICATION_STATUSES,
  getDirectUpiConfig,
  toPaise,
  fromPaise,
  buildUpiUri,
  isValidUpiVpa,
  generateLinkToken,
  hashLinkToken,
  maskUtr,
  signGatewayPayload,
  verifyGatewaySignature,
} from './direct-upi-core.mjs';

export {
  PAID_APPLICATION_STATUSES,
  getDirectUpiConfig,
  toPaise,
  fromPaise,
  buildUpiUri,
  isValidUpiVpa,
  generateLinkToken,
  hashLinkToken,
  maskUtr,
  signGatewayPayload,
  verifyGatewaySignature,
};

function assertSafeGatewayUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  const allowHttp = process.env.UPI_ALLOW_INSECURE_GATEWAY_URL === 'true';
  if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) {
    throw Object.assign(new Error('UPI_GATEWAY_URL must use HTTPS.'), { status: 503 });
  }
  if (!allowHttp && (isLoopback || host.startsWith('10.') || host.startsWith('192.168.') || host === '169.254.169.254')) {
    throw Object.assign(new Error('UPI_GATEWAY_URL cannot point to a private or loopback host.'), { status: 503 });
  }
  return parsed.toString().replace(/\/+$/, '');
}

export async function callUpiGateway(method, path, body = undefined) {
  const cfg = getDirectUpiConfig();
  if (!cfg.configured) {
    throw Object.assign(
      new Error('Direct UPI gateway is not configured on this server. Set UPI_GATEWAY_URL, UPI_API_KEY, and UPI_WEBHOOK_SECRET.'),
      { status: 503 },
    );
  }
  const base = assertSafeGatewayUrl(cfg.gatewayUrl);
  const rawBody = body === undefined ? '' : JSON.stringify(body);
  const timestamp = String(Date.now());
  const signature = signGatewayPayload(cfg.webhookSecret, timestamp, rawBody);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(rawBody ? { 'content-type': 'application/json' } : {}),
        'x-app-id': cfg.appId,
        'x-api-key': cfg.apiKey,
        'x-timestamp': timestamp,
        'x-signature': signature,
      },
      body: rawBody || undefined,
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw Object.assign(new Error(data?.error || `UPI gateway error (${res.status}).`), { status: res.status >= 500 ? 502 : res.status });
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export async function deliverConfirmationEmails(orderId) {
  for (const target of ['applicant', 'admin']) {
    const ref = db.collection('paymentEmailOutbox').doc(`${orderId}-${target}`);
    try {
      const claimed = await db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        if (!snap.exists) return null;
        const data = snap.data();
        if (['sent', 'skipped'].includes(data.status)) return null;
        if (data.status === 'sending' && Date.now() - Number(data.sendingAtMs || 0) < 120_000) return null;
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
      await ref.update({
        status: delivery?.sent ? 'sent' : 'skipped',
        ...(delivery?.sent ? { sentAt: FieldValue.serverTimestamp() } : { skipReason: 'email_not_configured' }),
        updatedAt: FieldValue.serverTimestamp(),
      });
    } catch (err) {
      console.error(`[direct-upi] email delivery failed (${target})`, err?.message || err);
      await ref.set(
        {
          status: 'pending',
          lastError: String(err?.message || 'Email failed').slice(0, 240),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true },
      ).catch(() => {});
    }
  }
}

/**
 * Atomically marks a direct UPI order PAID_VERIFIED inside Firestore, enforcing:
 *  - global unique UTR claim (no double-crediting across orders/links/manual overrides)
 *  - atomic application transition payment_pending -> manual_verification_pending
 *  - duplicate-payment protection (never downgrades already-paid applications)
 *  - lead upiPayment & payment-link status sync
 *  - applicant + admin notifications & email outbox
 */
export async function applyVerifiedUpiPayment({
  orderId,
  amountPaidPaise,
  utr = '',
  bankCode = '',
  channel = '',
  paidAtMs = Date.now(),
  manualOverride = false,
  actorUid = null,
  eventId = null,
  webhookEventRef = null,
  webhookEventDoc = null,
}) {
  const cleanUtr = String(utr || '').trim().toUpperCase();
  const orderRef = db.collection('upiOrders').doc(String(orderId));
  const utrRef = cleanUtr ? db.collection('upiUtrClaims').doc(cleanUtr) : null;

  const outcome = await db.runTransaction(async tx => {
    const reads = [tx.get(orderRef)];
    if (utrRef) reads.push(tx.get(utrRef));
    if (webhookEventRef) reads.push(tx.get(webhookEventRef));
    const results = await Promise.all(reads);

    let idx = 0;
    const orderSnap = results[idx++];
    const utrSnap = utrRef ? results[idx++] : null;
    const seenEventSnap = webhookEventRef ? results[idx++] : null;

    if (seenEventSnap?.exists) return { duplicateEvent: true };
    if (!orderSnap.exists) return { missing: true };
    const order = orderSnap.data();

    if (order.status === 'PAID_VERIFIED') {
      if (webhookEventRef && webhookEventDoc) tx.create(webhookEventRef, webhookEventDoc);
      return { duplicate: true, alreadyVerified: true };
    }

    if (utrSnap?.exists && utrSnap.data()?.orderId !== orderRef.id) {
      throw Object.assign(
        new Error(`UTR ${cleanUtr} has already been claimed by order ${utrSnap.data()?.orderId}.`),
        { status: 409 },
      );
    }

    const expectedPayable = Number(order.payableAmountPaise || toPaise(order.amount) || 0);
    const amountNum = Number(amountPaidPaise);
    const amountExact =
      Number.isInteger(amountNum) &&
      amountNum > 0 &&
      (amountNum === expectedPayable || amountNum === Number(order.baseAmountPaise || expectedPayable));

    // Read target record (application or lead) and link inside transaction before writing.
    const linkRef = order.linkId ? db.collection('upiPaymentLinks').doc(String(order.linkId)) : null;
    const targetRef =
      order.targetType === 'application' && order.targetId
        ? db.collection('agentApplications').doc(String(order.targetId))
        : order.targetType === 'lead' && order.targetId
          ? db.collection('leads').doc(String(order.targetId))
          : null;

    const linkSnap = linkRef ? await tx.get(linkRef) : null;
    const targetSnap = targetRef ? await tx.get(targetRef) : null;

    if (webhookEventRef && webhookEventDoc) {
      tx.create(webhookEventRef, webhookEventDoc);
    }

    if (!manualOverride && !amountExact) {
      tx.update(orderRef, {
        status: 'AMOUNT_MISMATCH_REVIEW',
        amountPaidPaise: Number.isFinite(amountNum) ? amountNum : null,
        amountPaid: Number.isFinite(amountNum) ? fromPaise(amountNum) : null,
        utr: cleanUtr || order.utr || '',
        matchedBankCode: bankCode || '',
        matchedChannel: channel || '',
        matchedEventId: eventId || null,
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.create(db.collection('notifications').doc(), {
        recipientRole: 'admin',
        recipientUid: null,
        title: 'UPI payment amount mismatch',
        message: `Order ${orderRef.id} expected ₹${fromPaise(expectedPayable)} but received ₹${fromPaise(amountNum)}. Review before approving.`,
        createdAt: FieldValue.serverTimestamp(),
        read: false,
      });
      return { reviewRequired: true };
    }

    // Check duplicate payment on already-paid application
    let duplicatePaid = false;
    if (order.targetType === 'application' && targetSnap?.exists) {
      const appData = targetSnap.data();
      const paidOrderId = appData.upiOrderId || appData.paymentOrderId || appData.currentOrderId || '';
      if (PAID_APPLICATION_STATUSES.has(String(appData.status || '')) && paidOrderId && paidOrderId !== orderRef.id) {
        duplicatePaid = true;
      }
    }

    const finalOrderStatus = duplicatePaid ? 'DUPLICATE_PAID' : 'PAID_VERIFIED';
    const paidInr = fromPaise(amountNum > 0 ? amountNum : expectedPayable);

    if (utrRef && !utrSnap?.exists) {
      tx.create(utrRef, {
        utr: cleanUtr,
        orderId: orderRef.id,
        targetType: order.targetType || 'standalone',
        targetId: order.targetId || '',
        amountPaidPaise: amountNum > 0 ? amountNum : expectedPayable,
        manualOverride: Boolean(manualOverride),
        claimedByUid: actorUid || null,
        createdAt: FieldValue.serverTimestamp(),
      });
    }

    tx.update(orderRef, {
      status: finalOrderStatus,
      utr: cleanUtr || order.utr || '',
      amountPaidPaise: amountNum > 0 ? amountNum : expectedPayable,
      amountPaid: paidInr,
      matchedBankCode: bankCode || (manualOverride ? 'manual' : ''),
      matchedChannel: channel || (manualOverride ? 'manual_override' : ''),
      matchedEventId: eventId || null,
      manualOverride: Boolean(manualOverride),
      verifiedByUid: actorUid || null,
      paidAtMs: Number(paidAtMs) || Date.now(),
      verifiedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });

    if (linkRef && linkSnap?.exists) {
      tx.update(linkRef, {
        status: duplicatePaid ? 'DUPLICATE_PAID' : 'PAID',
        amountPaid: paidInr,
        utr: cleanUtr || '',
        verifiedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    if (order.targetType === 'application' && targetSnap?.exists) {
      const appData = targetSnap.data();
      if (duplicatePaid) {
        tx.create(db.collection('notifications').doc(), {
          recipientRole: 'admin',
          recipientUid: null,
          title: 'Duplicate UPI payment received: refund needed',
          message: `Order ${orderRef.id} received ₹${paidInr}, but application ${targetSnap.id} is already paid. Review for refund.`,
          applicationId: targetSnap.id,
          createdAt: FieldValue.serverTimestamp(),
          read: false,
        });
      } else {
        const nextApp = {
          upiOrderId: orderRef.id,
          currentOrderId: orderRef.id,
          paymentOrderId: orderRef.id,
          paymentMethod: 'direct_upi',
          paymentVerified: true,
          paymentStatus: 'PAID_VERIFIED',
          paymentAmount: paidInr,
          paymentUtr: cleanUtr || '',
          automaticVerification: {
            ...(appData.automaticVerification || {}),
            paymentVerified: true,
            checkedAt: FieldValue.serverTimestamp(),
          },
          updatedAt: FieldValue.serverTimestamp(),
        };
        if (appData.status === 'payment_pending') {
          nextApp.status = 'manual_verification_pending';
        }
        tx.update(targetRef, nextApp);

        if (appData.uid) {
          tx.create(db.collection('notifications').doc(), {
            recipientUid: appData.uid,
            title: 'Registration payment confirmed',
            message: `Your ₹${paidInr} UPI registration payment is confirmed${cleanUtr ? ` (UTR ${cleanUtr})` : ''}. Your application is awaiting review.`,
            applicationId: targetSnap.id,
            createdAt: FieldValue.serverTimestamp(),
            read: false,
          });
        }
        tx.create(db.collection('notifications').doc(), {
          recipientRole: 'admin',
          recipientUid: null,
          title: 'Paid partner application ready for review',
          message: `Application ${targetSnap.id} paid ₹${paidInr} via direct UPI${cleanUtr ? ` (UTR ${cleanUtr})` : ''}.`,
          applicationId: targetSnap.id,
          createdAt: FieldValue.serverTimestamp(),
          read: false,
        });

        const outbox = db.collection('paymentEmailOutbox');
        if (appData.email) {
          tx.set(outbox.doc(`${orderRef.id}-applicant`), {
            orderId: orderRef.id,
            to: appData.email,
            name: appData.fullName || 'Applicant',
            subject: 'Bharat Financial Services — UPI payment received',
            text: `Hello ${appData.fullName || 'Applicant'},\n\nYour INR ${paidInr} UPI registration payment has been confirmed${cleanUtr ? ` (UTR: ${cleanUtr})` : ''}. Your application (${targetSnap.id}) is now awaiting verification.\n\nBharat Financial Services`,
            status: 'pending',
            attempts: 0,
            createdAt: FieldValue.serverTimestamp(),
          });
        }
        if (process.env.ADMIN_NOTIFICATION_EMAIL) {
          tx.set(outbox.doc(`${orderRef.id}-admin`), {
            orderId: orderRef.id,
            to: process.env.ADMIN_NOTIFICATION_EMAIL,
            name: 'Bharat Financial Services Admin',
            subject: 'Paid application ready for review (Direct UPI)',
            text: `Application ${targetSnap.id} (${appData.fullName || 'Applicant'}) has completed its INR ${paidInr} direct UPI payment${cleanUtr ? ` (UTR: ${cleanUtr})` : ''}.`,
            status: 'pending',
            attempts: 0,
            createdAt: FieldValue.serverTimestamp(),
          });
        }
      }
    } else if (order.targetType === 'lead' && targetSnap?.exists) {
      tx.update(targetRef, {
        upiPayment: {
          orderId: orderRef.id,
          linkId: order.linkId || '',
          status: 'PAID',
          amountPaid: paidInr,
          expectedAmount: fromPaise(order.baseAmountPaise || expectedPayable),
          amountComparison: 'EXACT',
          gateway: 'direct-upi',
          utr: cleanUtr || '',
          bankCode: bankCode || (manualOverride ? 'manual' : ''),
          syncedAt: Date.now(),
        },
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    return {
      verified: !duplicatePaid,
      duplicatePaid,
      status: finalOrderStatus,
      amountPaid: paidInr,
      utr: cleanUtr,
    };
  });

  if (outcome.verified) {
    void deliverConfirmationEmails(String(orderId)).catch(() => {});
  }
  return outcome;
}
