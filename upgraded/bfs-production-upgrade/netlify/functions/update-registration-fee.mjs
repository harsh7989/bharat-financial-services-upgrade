import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { audit } from './shared/audit.mjs';
import { normalizeAgentType } from './shared/agent-types.mjs';
import { json, parseJson, badRequest, methodNotAllowed } from './shared/http.mjs';

export default async request => {
  if (request.method !== 'PUT') return methodNotAllowed('PUT');
  try {
    const user = await requireUser(request, ['admin', 'staff']);
    const body = await parseJson(request);
    const requestedAgentType = body?.agentType || 'csc';
    if (!['csc', 'sales'].includes(requestedAgentType)) return badRequest('Choose a valid agent programme.');
    const agentType = normalizeAgentType(requestedAgentType);
    if (user.role === 'staff' && user.agentTypeScope !== 'all' && user.agentTypeScope !== agentType) {
      return badRequest('This staff role can only manage fees for its assigned agent programme.', 403);
    }
    if (body?.fee === undefined || body?.fee === null || String(body.fee).trim() === '') {
      return badRequest('Enter a fee amount. Use 0 only when the programme is intentionally free.');
    }
    const fee = Number(body.fee);
    if (!Number.isFinite(fee) || fee < 0 || fee > 10000) {
      return badRequest('Fee must be between ₹0 and ₹10,000. Enter 0 when no application fee is required.');
    }
    const field = agentType === 'sales' ? 'salesFee' : 'cscFee';
    const settingsRef = db.collection('settings').doc('registration');
    await settingsRef.set({
      [field]: fee,
      ...(agentType === 'csc' ? { fee } : {}),
      updatedAt: FieldValue.serverTimestamp(),
      updatedByUid: user.uid,
    }, { merge: true });
    try {
      await audit(user, 'registration-fee.updated', 'settings', 'registration', { agentType, fee });
    } catch (auditError) {
      console.error('Registration fee updated but audit logging failed', auditError);
    }
    return json(200, { agentType, fee });
  } catch (error) {
    console.error('update-registration-fee', error);
    return json(errorStatus(error), { error: error.message || 'Could not update the application fee.' });
  }
};
