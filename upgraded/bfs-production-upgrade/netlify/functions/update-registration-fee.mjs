import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { audit } from './shared/audit.mjs';
import { json, parseJson, badRequest, methodNotAllowed } from './shared/http.mjs';
export default async (request) => {
  if (request.method !== 'PUT') return methodNotAllowed('PUT');
  try {
    const user = await requireUser(request, ['admin']);
    const body = await parseJson(request);
    const fee = Number(body?.fee);
    if (!Number.isFinite(fee) || fee < 1 || fee > 10000) return badRequest('Fee must be between ₹1 and ₹10,000.');
    await db.collection('settings').doc('registration').set({ fee, updatedAt: FieldValue.serverTimestamp(), updatedByUid: user.uid }, { merge: true });
    await audit(user, 'registration-fee.updated', 'settings', 'registration', { fee });
    return json(200, { fee });
  } catch (error) {
    console.error('update-registration-fee', error);
    return json(errorStatus(error), { error: error.message || 'Could not update registration fee.' });
  }
};
