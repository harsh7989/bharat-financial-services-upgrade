import { randomBytes } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, getApplicationForUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { audit } from './shared/audit.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { json, parseJson, badRequest, methodNotAllowed } from './shared/http.mjs';
import {
  fromPaise,
  generateLinkToken,
  getDirectUpiConfig,
  hashLinkToken,
  toPaise,
} from './shared/direct-upi.mjs';

function resolvePublicOrigin(request) {
  const configured = String(process.env.APP_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (configured && /^https?:\/\//i.test(configured)) return configured;
  const originHeader = String(request.headers.get('origin') || '').trim().replace(/\/+$/, '');
  if (originHeader && /^https?:\/\//i.test(originHeader)) return originHeader;
  return new URL(request.url).origin;
}

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const user = await requireUser(request, ['admin', 'staff']);
    await rateLimit(user, 'upi-create-payment-link', 40, 10 * 60 * 1000);
    const body = await parseJson(request);
    if (!body) return badRequest('Invalid request body.');

    const targetType = String(body.targetType || 'standalone').trim().toLowerCase();
    const targetId = String(body.targetId || '').trim();
    const purpose = String(body.purpose || body.label || 'Service Fee').trim().slice(0, 80);
    const expiresInHours = Math.max(1, Math.min(720, Number(body.expiresInHours || 72)));

    if (!['lead', 'application', 'standalone'].includes(targetType)) {
      return badRequest('Invalid target type.');
    }

    let amountPaise = toPaise(body.amount);
    let targetName = String(body.customerName || '').trim().slice(0, 100);

    if (targetType === 'lead') {
      if (!targetId) return badRequest('Lead ID is required.');
      const { lead } = await getLeadForUser(user, targetId);
      targetName = targetName || String(lead.name || targetId).slice(0, 100);
    } else if (targetType === 'application') {
      if (!targetId) return badRequest('Application ID is required.');
      const { application: app } = await getApplicationForUser(user, targetId, 'payments.attach_external');
      targetName = targetName || String(app.fullName || targetId).slice(0, 100);
      if (!amountPaise && Number(app.registrationFee) > 0) {
        amountPaise = toPaise(app.registrationFee);
      }
    }

    if (!amountPaise || amountPaise > 10000000) {
      return badRequest('Amount must be between ₹1 and ₹1,00,000.');
    }

    const cfg = getDirectUpiConfig();
    const rawToken = generateLinkToken();
    const tokenHash = hashLinkToken(rawToken);
    const expiresAtMs = Date.now() + expiresInHours * 3600_000;
    const paymentUrl = `${resolvePublicOrigin(request)}/pay/${rawToken}`;

    let linkId = '';
    let created = false;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const candidate = `BFS-LNK-${randomBytes(9).toString('hex').toUpperCase()}`;
      try {
        await db.collection('upiPaymentLinks').doc(candidate).create({
          linkId: candidate,
          tokenHash,
          mode: cfg.mode,
          targetType,
          targetId: targetId || '',
          targetName: targetName || 'Customer',
          purpose,
          amountPaise,
          amount: fromPaise(amountPaise),
          amountPaid: 0,
          currency: 'INR',
          status: 'ACTIVE',
          paymentUrl,
          activeOrderId: '',
          utr: '',
          expiresAtMs,
          createdByUid: user.uid,
          createdByName: user.displayName || user.email || 'Staff',
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
        linkId = candidate;
        created = true;
        break;
      } catch (err) {
        const isCollision =
          err?.code === 6 ||
          err?.code === 'already-exists' ||
          /already exists/i.test(String(err?.message || ''));
        if (!isCollision) throw err;
      }
    }
    if (!created || !linkId) {
      throw Object.assign(new Error('Could not allocate a unique payment link ID. Please retry.'), { status: 503 });
    }

    if (targetType === 'lead' && targetId) {
      await db.collection('leads').doc(targetId).update({
        upiPayment: {
          linkId,
          orderId: '',
          status: 'PENDING',
          amountPaid: 0,
          expectedAmount: fromPaise(amountPaise),
          amountComparison: 'PENDING',
          paymentUrl,
          gateway: 'direct-upi',
          utr: '',
          syncedAt: Date.now(),
        },
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    await audit(user, 'upi.link.created', targetType, targetId || linkId, {
      linkId,
      amount: fromPaise(amountPaise),
      purpose,
    }).catch(() => {});

    return json(201, {
      ok: true,
      link: {
        linkId,
        mode: cfg.mode,
        targetType,
        targetId: targetId || '',
        targetName: targetName || 'Customer',
        purpose,
        amount: fromPaise(amountPaise),
        amountPaid: 0,
        status: 'ACTIVE',
        paymentUrl,
        expiresAtMs,
        createdAt: Date.now(),
      },
    });
  } catch (err) {
    console.error('upi-create-payment-link', err);
    return json(errorStatus(err), { error: err.message || 'Could not create payment link.' });
  }
};
