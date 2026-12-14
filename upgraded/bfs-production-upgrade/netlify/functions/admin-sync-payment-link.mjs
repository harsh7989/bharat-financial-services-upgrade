import { db } from './shared/admin.mjs';
import { requireUser, getApplicationForUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { audit } from './shared/audit.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { reconcileCashfreePaymentLink } from './shared/cashfree-payment-links.mjs';
import { json, parseJson, badRequest, methodNotAllowed } from './shared/http.mjs';

export default async (request) => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const admin = await requireUser(request, ['admin','staff']);
    await rateLimit(admin, 'cashfree-payment-link-sync', 30, 10 * 60 * 1000);
    const body = await parseJson(request);
    const targetType = String(body?.targetType || '');
    const targetId = String(body?.targetId || '').trim();
    const linkId = String(body?.linkId || '').trim();

    if (!['application', 'lead'].includes(targetType)) return badRequest('Choose a CSC application or customer lead.');
    if (!/^[A-Za-z0-9_-]{10,80}$/.test(targetId)) return badRequest('Enter a valid record ID.');
    if (!/^[A-Za-z0-9_-]{1,50}$/.test(linkId)) return badRequest('Enter the Cashfree merchant Link ID, not the public payment URL.');
    if (body?.confirmUniqueLink !== true) return badRequest('Confirm that this is a unique link assigned only to this person.');

    let expectedAmount;
    if (targetType === 'application') {
      const { application } = await getApplicationForUser(admin, targetId, 'payments.attach_external');
      const settingSnap = await db.collection('settings').doc('registration').get();
      expectedAmount = Number(application.registrationFee ?? settingSnap.data()?.fee ?? 499);
    } else {
      await getLeadForUser(admin, targetId, 'payments.attach_external');
      expectedAmount = Number(body?.expectedAmount);
    }
    if (!Number.isFinite(expectedAmount) || expectedAmount < 1 || expectedAmount > 10000) {
      return badRequest('Expected amount must be between ₹1 and ₹10,000.');
    }

    const result = await reconcileCashfreePaymentLink({
      linkId,
      targetType,
      targetId,
      expectedAmount,
      confirmedByUid: admin.uid,
      allowCreate: true,
    });
    await audit(admin, 'cashfree.payment-link.synced', targetType === 'application' ? 'agentApplication' : 'lead', targetId, {
      linkId,
      status: result.status,
      linkAmount: result.linkAmount,
      amountPaid: result.amountPaid,
      expectedAmount,
      environment: process.env.CASHFREE_ENV === 'production' ? 'production' : 'sandbox',
    });

    return json(200, { ok: true, targetType, targetId, linkId, ...result });
  } catch (error) {
    console.error('admin-sync-payment-link', error);
    return json(errorStatus(error), { error: error.message || 'Could not sync Cashfree payment link.' });
  }
};
