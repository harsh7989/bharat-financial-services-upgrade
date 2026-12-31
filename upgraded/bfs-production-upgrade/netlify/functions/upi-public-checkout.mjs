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
        const activeOrderId = String(link.activeOrderId || '');
        if (activeOrderId) {
          await db.collection('upiOrders').doc(activeOrderId).update({
            payerSubmittedUtr: utr,
            payerSubmittedAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
        await linkDoc.ref.update({
          payerSubmittedUtr: utr,
          updatedAt: FieldValue.serverTimestamp(),
        });
        await db.collection('notifications').doc().set({
          recipientRole: 'admin',
          recipientUid: null,
          title: 'Customer submitted UPI UTR',
          message: `Link ${link.linkId} (${link.purpose}) received UTR ${utr} for manual verification.`,
          createdAt: FieldValue.serverTimestamp(),
          read: false,
        });
        return json(200, { ok: true, submittedUtr: maskUtr(utr) });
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

    // Reuse active non-expired UPI order or create a fresh one atomically.
    const cfg = getDirectUpiConfig();
    let order = null;
    if (link.activeOrderId) {
      const ordSnap = await db.collection('upiOrders').doc(String(link.activeOrderId)).get();
      if (ordSnap.exists) {
        const ordData = ordSnap.data();
        if (ordData.status === 'PAID_VERIFIED') {
          return json(200, {
            ok: true,
            checkout: {
              businessName: cfg.merchantName,
              reference: maskReference(link.linkId),
              customerName: publicCustomerName(link.targetName),
              purpose: link.purpose || 'Payment',
              amount: fromPaise(link.amountPaise),
              payableAmount: Number(ordData.amountPaid || fromPaise(ordData.payableAmountPaise)),
              status: 'PAID_VERIFIED',
              utrMasked: ordData.utr ? maskUtr(ordData.utr) : '',
              mode: ordData.mode || cfg.mode,
            },
          });
        }
        if (ordData.status === 'PENDING' && Number(ordData.expiresAtMs || 0) > now) {
          order = ordData;
        }
      }
    }

    if (!order) {
      const orderId = `BFS-UPI-${Date.now().toString(36).toUpperCase().slice(-5)}${randomBytes(2).toString('hex').toUpperCase()}`;
      const expiresInSeconds = Math.min(900, Math.max(120, Math.floor((Number(link.expiresAtMs || now + 900_000) - now) / 1000)));
      let gatewayOrderId = '';
      let payableAmountPaise = Number(link.amountPaise);
      let upiUri = '';
      let expiresAtMs = now + expiresInSeconds * 1000;

      if (cfg.configured) {
        const gw = await callUpiGateway('POST', '/v1/orders', {
          externalOrderId: orderId,
          baseAmountPaise: Number(link.amountPaise),
          expiresInSeconds,
          targetType: link.targetType || 'standalone',
          targetRef: link.targetId || link.linkId,
          label: link.purpose || 'BFS Payment',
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
          note: link.purpose || 'BFS Payment',
        });
      }

      order = {
        orderId,
        gatewayOrderId,
        mode: cfg.mode,
        targetType: link.targetType || 'standalone',
        targetId: link.targetId || '',
        targetName: link.targetName || 'Customer',
        label: link.purpose || 'Payment',
        linkId: link.linkId,
        baseAmountPaise: Number(link.amountPaise),
        payableAmountPaise,
        amount: fromPaise(link.amountPaise),
        payableAmount: fromPaise(payableAmountPaise),
        currency: 'INR',
        upiUri,
        status: 'PENDING',
        expiresAtMs,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      };
      await db.collection('upiOrders').doc(orderId).set(order);
      await linkDoc.ref.update({ activeOrderId: orderId, updatedAt: FieldValue.serverTimestamp() });
    }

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
