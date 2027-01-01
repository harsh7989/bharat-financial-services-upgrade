import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, getApplicationForUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { audit } from './shared/audit.mjs';
import { json, parseJson, badRequest, methodNotAllowed } from './shared/http.mjs';
import { applyVerifiedUpiPayment, callUpiGateway, getDirectUpiConfig, toPaise } from './shared/direct-upi.mjs';

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const user = await requireUser(request, ['admin', 'staff']);
    const body = await parseJson(request);
    const action = String(body?.action || '').trim();
    const cfg = getDirectUpiConfig();

    if (action === 'cancel_link') {
      const linkId = String(body?.linkId || '').trim();
      if (!linkId) return badRequest('linkId is required.');
      const linkRef = db.collection('upiPaymentLinks').doc(linkId);
      const snap = await linkRef.get();
      if (!snap.exists) return badRequest('Payment link not found.', 404);
      const link = snap.data();
      if (user.role === 'staff') {
        if (link.targetType === 'application' && link.targetId) {
          await getApplicationForUser(user, link.targetId, 'payments.attach_external');
        } else if (link.targetType === 'lead' && link.targetId) {
          await getLeadForUser(user, link.targetId, 'payments.attach_external');
        } else if (link.createdByUid !== user.uid) {
          return badRequest('You can only cancel standalone payment links that you created.', 403);
        }
      }
      const nonCancellableStatuses = new Set([
        'PAID',
        'PAID_VERIFIED',
        'DUPLICATE_PAID',
        'PARTIAL',
        'UNDERPAID',
        'AMOUNT_MISMATCH_REVIEW',
      ]);
      if (nonCancellableStatuses.has(String(link.status || ''))) {
        return badRequest('A paid or partially paid link cannot be cancelled.', 409);
      }

      const activeOrderId = String(link.activeOrderId || '').trim();
      if (activeOrderId && cfg.configured) {
        let gwRes = null;
        try {
          gwRes = await callUpiGateway('POST', `/v1/orders/${encodeURIComponent(activeOrderId)}/cancel`);
        } catch (gwErr) {
          if (gwErr?.status !== 404) throw gwErr;
        }
        const gwStatus = String(gwRes?.order?.status || '').toUpperCase();
        if (nonCancellableStatuses.has(gwStatus)) {
          return badRequest('This payment link has already been paid on the gateway and cannot be cancelled.', 409);
        }
      }

      await db.runTransaction(async tx => {
        const freshLinkSnap = await tx.get(linkRef);
        if (!freshLinkSnap.exists) {
          throw Object.assign(new Error('Payment link not found.'), { status: 404 });
        }
        const freshLink = freshLinkSnap.data() || {};
        if (nonCancellableStatuses.has(String(freshLink.status || ''))) {
          throw Object.assign(new Error('A paid or partially paid link cannot be cancelled.'), { status: 409 });
        }
        const freshOrderId = String(freshLink.activeOrderId || '').trim();
        if (freshOrderId !== activeOrderId) {
          throw Object.assign(new Error('A new payment order was started on this link. Refresh and try again.'), { status: 409 });
        }
        if (freshOrderId) {
          const orderRef = db.collection('upiOrders').doc(freshOrderId);
          const freshOrderSnap = await tx.get(orderRef);
          if (freshOrderSnap.exists) {
            const freshOrder = freshOrderSnap.data() || {};
            if (nonCancellableStatuses.has(String(freshOrder.status || '').toUpperCase()) || freshOrder.paidAtMs) {
              throw Object.assign(new Error('This payment link has a verified payment and cannot be cancelled.'), { status: 409 });
            }
            tx.set(orderRef, { status: 'CANCELLED', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
          }
        }
        tx.update(linkRef, { status: 'CANCELLED', updatedAt: FieldValue.serverTimestamp() });
      });

      await audit(user, 'upi.link.cancelled', 'upiPaymentLink', linkId, {}).catch(() => {});
      return json(200, { ok: true, linkId, status: 'CANCELLED' });
    }

    // All reconciliation overrides below are System Owner (admin) only.
    if (user.role !== 'admin') {
      return badRequest('Only the System Owner can reconcile unmatched credits or override UTRs.', 403);
    }

    if (action === 'dismiss_credit') {
      const eventId = String(body?.eventId || '').trim();
      if (!eventId) return badRequest('eventId is required.');
      if (cfg.configured) {
        await callUpiGateway('POST', `/v1/credits/${encodeURIComponent(eventId)}/dismiss`).catch(() => {});
      }
      await db.collection('upiUnmatchedCredits').doc(eventId).set(
        { status: 'DISMISSED', dismissedByUid: user.uid, updatedAt: FieldValue.serverTimestamp() },
        { merge: true },
      );
      await audit(user, 'upi.credit.dismissed', 'creditEvent', eventId, {}).catch(() => {});
      return json(200, { ok: true, eventId, status: 'DISMISSED' });
    }

    if (action === 'match_credit') {
      const eventId = String(body?.eventId || '').trim();
      const orderId = String(body?.orderId || '').trim();
      if (!eventId || !orderId) return badRequest('eventId and orderId are required.');

      const creditRef = db.collection('upiUnmatchedCredits').doc(eventId);
      const initialSnap = await creditRef.get();
      let seedCredit = initialSnap.exists ? initialSnap.data() : null;
      if (seedCredit && seedCredit.status !== 'OPEN' && seedCredit.status !== 'MATCHING') {
        return badRequest('Credit alert is already processed.', 409);
      }

      if (!seedCredit && cfg.configured) {
        const gwCredits = await callUpiGateway('GET', '/v1/credits/unmatched').catch(() => null);
        const found = Array.isArray(gwCredits?.credits)
          ? gwCredits.credits.find(c => String(c.eventId || '') === eventId)
          : null;
        if (found) {
          seedCredit = {
            eventId,
            amountPaise: Number(found.amountPaise || 0),
            amount: Number(found.amountPaise || 0) / 100,
            utr: String(found.utr || ''),
            bankCode: String(found.bankCode || 'generic'),
            channel: String(found.channel || 'email'),
            senderVpa: String(found.senderVpa || ''),
            snippet: String(found.snippet || ''),
            occurredAtMs: Number(found.occurredAtMs || Date.now()),
            status: 'OPEN',
          };
        }
      }
      if (!seedCredit) return badRequest('Unmatched credit not found.', 404);

      const lockId = `${user.uid}:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
      const nowMs = Date.now();
      const credit = await db.runTransaction(async tx => {
        const freshSnap = await tx.get(creditRef);
        const current = freshSnap.exists ? freshSnap.data() : seedCredit;
        const status = String(current?.status || 'OPEN');
        if (status === 'MATCHED' || status === 'DISMISSED') {
          throw Object.assign(new Error('Credit alert is already processed.'), { status: 409 });
        }
        if (status === 'MATCHING' && nowMs - Number(current?.matchingAtMs || 0) < 120_000) {
          throw Object.assign(new Error('Credit alert is currently being matched by another request.'), { status: 409 });
        }
        const reserved = {
          ...current,
          eventId,
          status: 'MATCHING',
          matchingLockId: lockId,
          matchingOrderId: orderId,
          matchingByUid: user.uid,
          matchingAtMs: nowMs,
          updatedAt: FieldValue.serverTimestamp(),
        };
        tx.set(creditRef, reserved, { merge: true });
        return current;
      });

      const releaseLock = async () => {
        await db.runTransaction(async tx => {
          const snap = await tx.get(creditRef);
          if (!snap.exists) return;
          const data = snap.data() || {};
          if (data.status === 'MATCHING' && data.matchingLockId === lockId) {
            tx.update(creditRef, {
              status: 'OPEN',
              matchingLockId: FieldValue.delete(),
              matchingOrderId: FieldValue.delete(),
              matchingByUid: FieldValue.delete(),
              matchingAtMs: FieldValue.delete(),
              updatedAt: FieldValue.serverTimestamp(),
            });
          }
        }).catch(() => {});
      };

      let outcome;
      try {
        if (cfg.configured) {
          try {
            await callUpiGateway('POST', `/v1/credits/${encodeURIComponent(eventId)}/match`, { orderId });
          } catch (gwErr) {
            if (gwErr?.status !== 404) {
              throw gwErr;
            }
          }
        }
        outcome = await applyVerifiedUpiPayment({
          orderId,
          amountPaidPaise: Number(credit.amountPaise || 0),
          utr: String(credit.utr || ''),
          bankCode: String(credit.bankCode || ''),
          channel: String(credit.channel || ''),
          paidAtMs: Number(credit.occurredAtMs || Date.now()),
          manualOverride: true,
          actorUid: user.uid,
          eventId,
        });
        if (outcome?.missing) {
          throw Object.assign(new Error('Target order not found.'), { status: 404 });
        }
      } catch (err) {
        await releaseLock();
        throw err;
      }

      await creditRef.set(
        {
          ...credit,
          eventId,
          status: 'MATCHED',
          matchedOrderId: orderId,
          matchedByUid: user.uid,
          matchingLockId: FieldValue.delete(),
          matchingOrderId: FieldValue.delete(),
          matchingByUid: FieldValue.delete(),
          matchingAtMs: FieldValue.delete(),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true },
      );
      await audit(user, 'upi.credit.matched', 'upiOrder', orderId, { eventId, utr: credit.utr || '' }).catch(() => {});
      return json(200, { ok: true, ...outcome });
    }

    if (action === 'manual_mark_paid') {
      const orderId = String(body?.orderId || '').trim();
      const utr = String(body?.utr || '').replace(/\s+/g, '').toUpperCase();
      const amountPaise = toPaise(body?.amount);
      if (!orderId || !/^[A-Z0-9]{10,22}$/.test(utr)) {
        return badRequest('Provide a valid orderId and 10–22 character UTR / reference number.');
      }
      const ordSnap = await db.collection('upiOrders').doc(orderId).get();
      if (!ordSnap.exists) return badRequest('Order not found.', 404);
      const ord = ordSnap.data();

      const outcome = await applyVerifiedUpiPayment({
        orderId,
        amountPaidPaise: amountPaise || Number(ord.payableAmountPaise || ord.baseAmountPaise || 0),
        utr,
        bankCode: String(body?.bankCode || 'manual'),
        channel: 'manual_override',
        paidAtMs: Date.now(),
        manualOverride: true,
        actorUid: user.uid,
      });
      await audit(user, 'upi.order.manual_paid', 'upiOrder', orderId, { utr }).catch(() => {});
      return json(200, { ok: true, ...outcome });
    }

    return badRequest('Unsupported action.');
  } catch (err) {
    console.error('admin-upi-action', err);
    return json(errorStatus(err), { error: err.message || 'Action failed.' });
  }
};
