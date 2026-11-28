import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { json, parseJson, safeString, badRequest, methodNotAllowed } from './shared/http.mjs';
import { audit } from './shared/audit.mjs';

const STATUSES = new Set(['New', 'Contacted', 'Processing', 'Approved', 'Rejected']);
export default async (request) => {
  if (request.method !== 'PATCH') return methodNotAllowed('PATCH');
  try {
    const user = await requireUser(request, ['admin']);
    const body = await parseJson(request);
    if (!body) return badRequest('Invalid request body.');
    const { ref, lead } = await getLeadForUser(user, body.leadId);
    const patch = {};
    if (body.status !== undefined) {
      if (!STATUSES.has(body.status)) return badRequest('Invalid lead status.');
      patch.status = body.status;
    }
    if (body.internal !== undefined) patch.internal = safeString(body.internal, 3000);
    if (!Object.keys(patch).length) return badRequest('No supported fields were supplied.');
    patch.updatedAt = FieldValue.serverTimestamp();
    await ref.update(patch);
    await audit(user, 'lead.updated', 'lead', body.leadId, { fields: Object.keys(patch) });
    return json(200, { ok: true, lead: { ...lead, ...Object.fromEntries(Object.entries(patch).filter(([key])=>key!=='updatedAt')), updatedAt: Date.now() } });
  } catch (error) {
    console.error('update-lead', error);
    return json(errorStatus(error), { error: error.message || 'Could not update lead.' });
  }
};
