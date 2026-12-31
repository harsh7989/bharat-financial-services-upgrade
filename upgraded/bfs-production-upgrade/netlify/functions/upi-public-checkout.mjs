import { randomBytes } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { json, parseJson, badRequest } from './shared/http.mjs';
import {
  buildUpiUri,
  callUpiGateway,
  fromPaise,
  getDirectUpiConfig,
  hashLinkToken,
  maskUtr,
} from './shared/direct-upi.mjs';

function maskReference(linkId) {
  return String(linkId || '').slice(-8);
}

function publicCustomerName(targetName) {
  const cleaned = String(targetName || '').trim();
  if (!cleaned || cleaned.toLowerCase() === 'customer') return '';
  return cleaned.slice(0, 80);
}

/**
 * Public unauthenticated checkout endpoint for /pay/<token>.
 * NEVER leaks customer mobile, email, PAN, documents, or internal notes.
 */
export default async request => {
  try {
    const url = new URL(request.url);
    const body = request.method === 'POST' ? await parseJson(request) : null;
    const rawToken = String(url.searchParams.get('token') || body?.token || '').trim();
    if (!/^[A-Za-z0-9_-]{16,80}$/.test(rawToken)) {
      return badRequest('Invalid payment link.', 404);
    }

    const tokenHash = hashLinkToken(rawToken);
    const snap = await db.collection('upiPaymentLinks').where('tokenHash', '==', tokenHash).limit(1).get();
    if (snap.empty) {
      return json(404, { error: 'This payment link could not be found.' });
    }
    const linkDoc = snap.docs[0];
    const link = linkDoc.data();
    const now = Date.now();

    // Handle customer-submitted UTR (queued for admin verification — never auto-approves!)
    if (request.method === 'POST') {
      const action = String(body?.action || '').trim();
      if (action === 'submit_utr') {
        const utr = String(body?.utr || '').replace(/\s+/g, '').toUpperCase();
        if (!/^[A-Z0-9]{10,22}$/.test(utr)) {
          return badRequest('Enter a valid 12-digit UPI UTR / reference number.');
        }

        const windowMs = 15 * 60 * 1000;
        const cooldownMs = 30 * 1000;
        const maxPerWindow = 3;

        const outcome = await db.runTransaction(async tx => {
          const freshSnap = await tx.get(linkDoc.ref);
          if (!freshSnap.exists) return { status: 404, error: 'This payment link could not be found.' };
          const fresh = freshSnap.data() || {};
          const txNow = Date.now();

          if (fresh.status === 'PAID' || fresh.status === 'DUPLICATE_PAID') {
            return { status: 409, error: 'This payment link has already been verified.' };
          }
          if (fresh.status === 'CANCELLED') {
            return { status: 410, error: 'This payment link has been cancelled.' };
          }
          if (fresh.expiresAtMs && Number(fresh.expiresAtMs) <= txNow) {
            return { status: 410, error: 'This payment link has expired.' };
          }

          // Idempotent repeat of the exact same UTR — never create duplicate notifications.
          if (String(fresh.payerSubmittedUtr || '').trim().toUpperCase() === utr) {
            return { status: 200, duplicate: true };
          }

          const lastAt = Number(fresh.utrLastSubmittedAtMs || 0);
          if (lastAt > 0 && txNow - lastAt < cooldownMs) {
            return { status: 429, error: 'Please wait a moment before submitting another UTR reference.' };
          }

          const windowStart = Number(fresh.utrSubmitWindowStartMs || 0);
          const inWindow = windowStart > 0 && txNow - windowStart < windowMs;
          const prevCount = inWindow ? Number(fresh.utrSubmitCount || 0) : 0;
          if (prevCount >= maxPerWindow) {
            return { status: 429, error: 'Too many UTR submissions for this link. Please wait 15 minutes or contact support.' };
          }

          const activeOrderId = String(fresh.activeOrderId || '');
          if (activeOrderId) {
            tx.set(
              db.collection('upiOrders').doc(activeOrderId),
              {
                payerSubmittedUtr: utr,
                payerSubmittedAt: FieldValue.serverTimestamp(),
                updatedAt: FieldValue.serverTimestamp(),
              },
              { merge: true },
            );
          }

          tx.update(linkDoc.ref, {
            payerSubmittedUtr: utr,
            utrLastSubmittedAtMs: txNow,
            utrSubmitWindowStartMs: inWindow ? windowStart : txNow,
            utrSubmitCount: prevCount + 1,
            updatedAt: FieldValue.serverTimestamp(),
          });

          tx.set(db.collection('notifications').doc(), {
            recipientRole: 'admin',
            recipientUid: null,
            title: 'Customer submitted UPI UTR',
            message: `Link ${fresh.linkId} (${fresh.purpose}) received UTR ${utr} for manual verification.`,
            createdAt: FieldValue.serverTimestamp(),
            read: false,
          });

          return { status: 200, duplicate: false };
        });

        if (outcome.status >= 400) {
          return json(outcome.status, { error: outcome.error });
        }
        return json(200, { ok: true, submittedUtr: maskUtr(utr), duplicate: Boolean(outcome.duplicate) });
      }
      return badRequest('Unsupported checkout action.');
    }

    if (request.method !== 'GET') {
      return json(405, { error: 'Method not allowed.' });
    }

    // Expired or cancelled checks
    if (link.status === 'PAID' || link.status === 'DUPLICATE_PAID') {
      return json(200, {
        ok: true,
        checkout: {
          businessName: process.env.UPI_MERCHANT_NAME || 'Bharat Financial Services',
          reference: maskReference(link.linkId),
          customerName: publicCustomerName(link.targetName),
          purpose: link.purpose || 'Payment',
          amount: fromPaise(link.amountPaise),
          payableAmount: Number(link.amountPaid || fromPaise(link.amountPaise)),
          status: 'PAID_VERIFIED',
          utrMasked: link.utr ? maskUtr(link.utr) : '',
          mode: link.mode || 'test',
        },
      });
    }

    if (link.status === 'CANCELLED' || (link.expiresAtMs && Number(link.expiresAtMs) <= now)) {
      return json(200, {
        ok: true,
        checkout: {
          businessName: process.env.UPI_MERCHANT_NAME || 'Bharat Financial Services',
          reference: maskReference(link.linkId),
          customerName: publicCustomerName(link.targetName),
          purpose: link.purpose || 'Payment',
          amount: fromPaise(link.amountPaise),
          payableAmount: fromPaise(link.amountPaise),
          status: link.status === 'CANCELLED' ? 'CANCELLED' : 'EXPIRED',
          mode: link.mode || 'test',
        },
      });
    }

    // Reuse active non-expired UPI order or reserve creation atomically per link.
    const cfg = getDirectUpiConfig();
    const lockTtlMs = 30_000;
    const paidCheckout = (ordData, targetLink) => json(200, {
      ok: true,
      checkout: {
        businessName: cfg.merchantName,
        reference: maskReference(targetLink.linkId),
        customerName: publicCustomerName(targetLink.targetName),
        purpose: targetLink.purpose || 'Payment',
        amount: fromPaise(targetLink.amountPaise),
        payableAmount: Number(ordData.amountPaid || fromPaise(ordData.payableAmountPaise)),
        status: 'PAID_VERIFIED',
        utrMasked: ordData.utr ? maskUtr(ordData.utr) : '',
        mode: ordData.mode || cfg.mode,
      },
    });

    let order = null;
    let lockId = '';
    let reservedLink = link;

    for (let attempt = 0; attempt < 4; attempt += 1) {
      const attemptNow = Date.now();
      const candidateLockId = randomBytes(8).toString('hex');
      const slot = await db.runTransaction(async tx => {
        const freshLinkSnap = await tx.get(linkDoc.ref);
        if (!freshLinkSnap.exists) return { state: 'missing' };
        const freshLink = freshLinkSnap.data() || {};
        if (freshLink.status === 'CANCELLED') return { state: 'cancelled', link: freshLink };
        if (freshLink.status === 'PAID') return { state: 'paid_link', link: freshLink };
        if (Number(freshLink.expiresAtMs || 0) > 0 && Number(freshLink.expiresAtMs) < attemptNow) {
          return { state: 'expired', link: freshLink };
        }

        if (freshLink.activeOrderId) {
          const ordRef = db.collection('upiOrders').doc(String(freshLink.activeOrderId));
          const ordSnap = await tx.get(ordRef);
          if (ordSnap.exists) {
            const ordData = ordSnap.data() || {};
            if (ordData.status === 'PAID_VERIFIED') {
              return { state: 'paid_order', order: ordData, link: freshLink };
            }
            if (ordData.status === 'PENDING' && Number(ordData.expiresAtMs || 0) > attemptNow) {
              return { state: 'reuse', order: ordData, link: freshLink };
            }
          }
        }

        const existingLock = freshLink.orderCreationLock;
        if (existingLock?.lockId && Number(existingLock.expiresAtMs || 0) > attemptNow) {
          return { state: 'locked', link: freshLink };
        }

        tx.update(linkDoc.ref, {
          orderCreationLock: { lockId: candidateLockId, expiresAtMs: attemptNow + lockTtlMs },
          updatedAt: FieldValue.serverTimestamp(),
        });
        return { state: 'reserved', lockId: candidateLockId, link: freshLink };
      });

      if (slot.state === 'missing') return json(404, { error: 'Payment link not found.' });
      if (slot.state === 'cancelled') return json(410, { error: 'This payment link has been cancelled.' });
      if (slot.state === 'expired') return json(410, { error: 'This payment link has expired.' });
      if (slot.state === 'paid_order') return paidCheckout(slot.order, slot.link);
      if (slot.state === 'paid_link') {
        return json(200, {
          ok: true,
          checkout: {
            businessName: cfg.merchantName,
            reference: maskReference(slot.link.linkId),
            customerName: publicCustomerName(slot.link.targetName),
            purpose: slot.link.purpose || 'Payment',
            amount: fromPaise(slot.link.amountPaise),
            payableAmount: Number(slot.link.amountPaid || fromPaise(slot.link.amountPaise)),
            status: 'PAID_VERIFIED',
            utrMasked: slot.link.utr ? maskUtr(slot.link.utr) : '',
            mode: slot.link.mode || cfg.mode,
          },
        });
      }
      if (slot.state === 'reuse') {
        order = slot.order;
        reservedLink = slot.link;
        break;
      }
      if (slot.state === 'reserved') {
        lockId = slot.lockId;
        reservedLink = slot.link;
        break;
      }
      if (attempt < 3) {
        await new Promise(resolve => setTimeout(resolve, 400));
      }
    }

    if (!order && !lockId) {
      return json(409, { error: 'Payment session is being prepared. Please try again in a moment.' });
    }

    if (!order) {
      let committed = false;
      try {
        const orderId = `BFS-UPI-${Date.now().toString(36).toUpperCase().slice(-5)}${randomBytes(2).toString('hex').toUpperCase()}`;
        const expiresInSeconds = Math.min(900, Math.max(120, Math.floor((Number(reservedLink.expiresAtMs || now + 900_000) - now) / 1000)));
        let gatewayOrderId = '';
        let payableAmountPaise = Number(reservedLink.amountPaise);
        let upiUri = '';
        let expiresAtMs = now + expiresInSeconds * 1000;

        if (cfg.configured) {
          const gw = await callUpiGateway('POST', '/v1/orders', {
            externalOrderId: orderId,
            baseAmountPaise: Number(reservedLink.amountPaise),
            expiresInSeconds,
            targetType: reservedLink.targetType || 'standalone',
            targetRef: reservedLink.targetId || reservedLink.linkId,
            label: reservedLink.purpose || 'BFS Payment',
          });
          gatewayOrderId = String(gw.order?.gatewayOrderId || '');
          payableAmountPaise = Number(gw.order?.payableAmountPaise || payableAmountPaise);
          upiUri = String(gw.order?.upiUri || '');
          expiresAtMs = Number(gw.order?.expiresAtMs || expiresAtMs);
        } else {
          const vpa = cfg.merchantVpa || 'test@upi';
          upiUri = buildUpiUri({
            vpa,
            payeeName: cfg.merchantName,
            amountPaise: payableAmountPaise,
            ref: orderId,
            note: reservedLink.purpose || 'BFS Payment',
          });
        }

        const newOrder = {
          orderId,
          gatewayOrderId,
          mode: cfg.mode,
          targetType: reservedLink.targetType || 'standalone',
          targetId: reservedLink.targetId || '',
          targetName: reservedLink.targetName || 'Customer',
          label: reservedLink.purpose || 'Payment',
          linkId: reservedLink.linkId,
          baseAmountPaise: Number(reservedLink.amountPaise),
          payableAmountPaise,
          amount: fromPaise(reservedLink.amountPaise),
          payableAmount: fromPaise(payableAmountPaise),
          currency: 'INR',
          upiUri,
          status: 'PENDING',
          expiresAtMs,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        };

        const commitResult = await db.runTransaction(async tx => {
          const freshSnap = await tx.get(linkDoc.ref);
          if (!freshSnap.exists) return { state: 'missing' };
          const freshLink = freshSnap.data() || {};
          if (freshLink.status === 'CANCELLED') {
            if (freshLink.orderCreationLock?.lockId === lockId) {
              tx.update(linkDoc.ref, { orderCreationLock: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() });
            }
            return { state: 'cancelled' };
          }
          if (freshLink.status === 'PAID') {
            if (freshLink.orderCreationLock?.lockId === lockId) {
              tx.update(linkDoc.ref, { orderCreationLock: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() });
            }
            return { state: 'paid', link: freshLink };
          }
          if (freshLink.orderCreationLock?.lockId !== lockId) {
            if (freshLink.activeOrderId) {
              const existingSnap = await tx.get(db.collection('upiOrders').doc(String(freshLink.activeOrderId)));
              if (existingSnap.exists) return { state: 'reuse', order: existingSnap.data(), link: freshLink };
            }
            return { state: 'conflict' };
          }
          tx.set(db.collection('upiOrders').doc(orderId), newOrder);
          tx.update(linkDoc.ref, {
            activeOrderId: orderId,
            orderCreationLock: FieldValue.delete(),
            updatedAt: FieldValue.serverTimestamp(),
          });
          return { state: 'created', order: newOrder, link: freshLink };
        });

        committed = true;
        if (commitResult.state === 'missing') return json(404, { error: 'Payment link not found.' });
        if (commitResult.state === 'cancelled') return json(410, { error: 'This payment link has been cancelled.' });
        if (commitResult.state === 'conflict') {
          return json(409, { error: 'Payment session changed while loading. Please refresh.' });
        }
        if (commitResult.state === 'paid') {
          return json(200, {
            ok: true,
            checkout: {
              businessName: cfg.merchantName,
              reference: maskReference(commitResult.link.linkId),
              customerName: publicCustomerName(commitResult.link.targetName),
              purpose: commitResult.link.purpose || 'Payment',
              amount: fromPaise(commitResult.link.amountPaise),
              payableAmount: Number(commitResult.link.amountPaid || fromPaise(commitResult.link.amountPaise)),
              status: 'PAID_VERIFIED',
              utrMasked: commitResult.link.utr ? maskUtr(commitResult.link.utr) : '',
              mode: commitResult.link.mode || cfg.mode,
            },
          });
        }
        order = commitResult.order;
        reservedLink = commitResult.link;
      } finally {
        if (!committed) {
          await db.runTransaction(async tx => {
            const freshSnap = await tx.get(linkDoc.ref);
            if (freshSnap.exists && freshSnap.data()?.orderCreationLock?.lockId === lockId) {
              tx.update(linkDoc.ref, { orderCreationLock: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() });
            }
          }).catch(() => {});
        }
      }
    }

    link.linkId = reservedLink.linkId;
    link.targetName = reservedLink.targetName;
    link.purpose = reservedLink.purpose;
    link.amountPaise = reservedLink.amountPaise;
    link.payerSubmittedUtr = reservedLink.payerSubmittedUtr;

    return json(200, {
      ok: true,
      checkout: {
        businessName: cfg.merchantName,
        reference: maskReference(link.linkId),
        customerName: publicCustomerName(link.targetName),
        purpose: link.purpose || 'Payment',
        amount: fromPaise(link.amountPaise),
        payableAmount: fromPaise(order.payableAmountPaise),
        payableAmountPaise: order.payableAmountPaise,
        paiseOffset: Number(order.payableAmountPaise) - Number(link.amountPaise),
        upiUri: order.upiUri,
        status: order.status,
        expiresAtMs: Number(order.expiresAtMs || 0),
        utrSubmitted: Boolean(order.payerSubmittedUtr || link.payerSubmittedUtr),
        mode: order.mode || cfg.mode,
      },
    });
  } catch (err) {
    console.error('upi-public-checkout', err);
    return json(500, { error: err.message || 'Could not load checkout.' });
  }
};
