import { randomBytes } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, getApplicationForUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { registrationFeeFromSettings } from './shared/agent-types.mjs';
import { audit } from './shared/audit.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { json, parseJson, badRequest, methodNotAllowed } from './shared/http.mjs';
import {
  buildUpiUri,
  callUpiGateway,
  fromPaise,
  getDirectUpiConfig,
  toPaise,
} from './shared/direct-upi.mjs';

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const user = await requireUser(request, ['unassigned', 'applicant', 'admin', 'staff']);
    await rateLimit(user, 'upi-create-order', 12, 10 * 60 * 1000);
    const body = await parseJson(request);
    if (!body) return badRequest('Invalid request body.');

    const targetType = String(body.targetType || '').trim().toLowerCase();
    const targetId = String(body.targetId || '').trim();
    if (!['application', 'lead', 'standalone'].includes(targetType)) {
      return badRequest('targetType must be application, lead, or standalone.');
    }

    let baseAmountPaise = null;
    let targetName = '';
    let label = String(body.label || body.purpose || 'Bharat Financial Services Payment').trim().slice(0, 80);

    if (targetType === 'application') {
      if (!targetId) return badRequest('applicationId is required.');
      let app;
      if (user.role === 'staff') {
        const scoped = await getApplicationForUser(user, targetId, 'payments.attach_external');
        app = scoped.application;
      } else {
        const appSnap = await db.collection('agentApplications').doc(targetId).get();
        if (!appSnap.exists) return badRequest('Agent application not found.', 404);
        app = appSnap.data();
        if (['applicant', 'unassigned'].includes(user.role) && app.uid !== user.uid) {
          return badRequest('You can only pay for your own application.', 403);
        }
      }
      if (['manual_verification_pending', 'payment_completed', 'approved', 'rejected'].includes(String(app.status || '')) && app.paymentVerified === true) {
        return badRequest('This application fee has already been verified.', 409);
      }
      // Strictly derive registration fee from server-side settings / locked application record.
      const settingsSnap = await db.collection('settings').doc('registration').get();
      const serverFee = Number(app.registrationFee ?? registrationFeeFromSettings(settingsSnap.data() || {}, app.agentType || 'csc'));
      baseAmountPaise = toPaise(serverFee);
      if (!baseAmountPaise) return badRequest('No registration fee is payable for this application.', 409);
      targetName = String(app.fullName || targetId).slice(0, 100);
      label = `${app.agentType === 'sales' ? 'Freelance Sales Representative' : 'Freelance Agent'} Registration Fee`;
    } else if (targetType === 'lead') {
      if (!['admin', 'staff'].includes(user.role)) return badRequest('Forbidden.', 403);
      const { lead } = await getLeadForUser(user, targetId);
      baseAmountPaise = toPaise(body.amount);
      if (!baseAmountPaise || baseAmountPaise > 10000000) {
        return badRequest('Amount must be between ₹1 and ₹1,00,000.');
      }
      targetName = String(lead.name || targetId).slice(0, 100);
    } else {
      if (!['admin', 'staff'].includes(user.role)) return badRequest('Forbidden.', 403);
      baseAmountPaise = toPaise(body.amount);
      if (!baseAmountPaise || baseAmountPaise > 10000000) {
        return badRequest('Amount must be between ₹1 and ₹1,00,000.');
      }
      targetName = String(body.customerName || 'Customer').slice(0, 100);
    }

    const cfg = getDirectUpiConfig();
    const orderId = `BFS-UPI-${Date.now().toString(36).toUpperCase().slice(-5)}${randomBytes(2).toString('hex').toUpperCase()}`;
    const expiresInSeconds = Math.max(300, Math.min(3600, Number(body.expiresInSeconds || 900)));

    let gatewayOrderId = '';
    let payableAmountPaise = baseAmountPaise;
    let upiUri = '';
    let expiresAtMs = Date.now() + expiresInSeconds * 1000;

    if (cfg.configured) {
      const gw = await callUpiGateway('POST', '/v1/orders', {
        externalOrderId: orderId,
        baseAmountPaise,
        expiresInSeconds,
        targetType,
        targetRef: targetId,
        label,
      });
      gatewayOrderId = String(gw.order?.gatewayOrderId || '');
      payableAmountPaise = Number(gw.order?.payableAmountPaise || baseAmountPaise);
      upiUri = String(gw.order?.upiUri || '');
      expiresAtMs = Number(gw.order?.expiresAtMs || expiresAtMs);
    } else {
      if (!cfg.merchantVpa) {
        return json(503, { error: 'Direct UPI gateway is not configured yet. Configure UPI_GATEWAY_URL and UPI_MERCHANT_VPA.' });
      }
      upiUri = buildUpiUri({
        vpa: cfg.merchantVpa,
        payeeName: cfg.merchantName,
        amountPaise: payableAmountPaise,
        ref: orderId,
        note: label,
      });
    }

    await db.collection('upiOrders').doc(orderId).set({
      orderId,
      gatewayOrderId,
      mode: cfg.mode,
      targetType,
      targetId: targetId || '',
      targetName,
      label,
      linkId: String(body.linkId || ''),
      baseAmountPaise,
      payableAmountPaise,
      amount: fromPaise(baseAmountPaise),
      payableAmount: fromPaise(payableAmountPaise),
      currency: 'INR',
      upiUri,
      status: 'PENDING',
      createdByUid: user.uid,
      expiresAtMs,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });

    await audit(user, 'upi.order.created', targetType, targetId || orderId, {
      orderId,
      amount: fromPaise(payableAmountPaise),
      mode: cfg.mode,
    }).catch(() => {});

    return json(201, {
      ok: true,
      order: {
        orderId,
        gatewayOrderId,
        mode: cfg.mode,
        targetType,
        targetId,
        targetName,
        label,
        baseAmountPaise,
        payableAmountPaise,
        payableAmount: fromPaise(payableAmountPaise),
        upiUri,
        status: 'PENDING',
        expiresAtMs,
      },
    });
  } catch (err) {
    console.error('upi-create-order', err);
    return json(errorStatus(err), { error: err.message || 'Could not create UPI order.' });
  }
};
