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
      if (link.status === 'PAID') return badRequest('A paid link cannot be cancelled.', 409);

      if (link.activeOrderId && cfg.configured) {
        await callUpiGateway('POST', `/v1/orders/${encodeURIComponent(String(link.activeOrderId))}/cancel`).catch(() => {});
      }
      await linkRef.update({ status: 'CANCELLED', updatedAt: FieldValue.serverTimestamp() });
      if (link.activeOrderId) {
        await db.collection('upiOrders').doc(String(link.activeOrderId)).set(
          { status: 'CANCELLED', updatedAt: FieldValue.serverTimestamp() },
          { merge: true },
        );
      }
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
      const creditSnap = await db.collection('upiUnmatchedCredits').doc(eventId).get();
      let credit = creditSnap.exists ? creditSnap.data() : null;
      if (credit && credit.status !== 'OPEN') return badRequest('Credit alert is already processed.', 409);

      if (!credit && cfg.configured) {
        const gwCredits = await callUpiGateway('GET', '/v1/credits/unmatched').catch(() => null);
        const found = Array.isArray(gwCredits?.credits)
          ? gwCredits.credits.find(c => String(c.eventId || '') === eventId)
          : null;
        if (found) {
          credit = {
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
      if (!credit) return badRequest('Unmatched credit not found.', 404);

      if (cfg.configured) {
        await callUpiGateway('POST', `/v1/credits/${encodeURIComponent(eventId)}/match`, { orderId }).catch(() => {});
      }
      const outcome = await applyVerifiedUpiPayment({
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
      await db.collection('upiUnmatchedCredits').doc(eventId).set(
        {
          ...credit,
          eventId,
          status: 'MATCHED',
          matchedOrderId: orderId,
          matchedByUid: user.uid,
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
