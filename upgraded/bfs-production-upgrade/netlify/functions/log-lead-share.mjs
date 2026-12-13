import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { audit } from './shared/audit.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { json, parseJson, badRequest, methodNotAllowed } from './shared/http.mjs';
export default async (request) => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const user = await requireUser(request, ['admin','agent','staff']);
    await rateLimit(user,'lead-share',30,60*1000);
    const body = await parseJson(request);
    if (!['whatsapp','copy-link','native-share'].includes(body?.channel)) return badRequest('Invalid share method.');
    await getLeadForUser(user, body.leadId);
    await audit(user, 'lead.shared', 'lead', body.leadId, { channel: body.channel });
    return json(200, { ok: true });
  } catch (error) {
    console.error('log-lead-share', error);
    return json(errorStatus(error), { error: error.message || 'Could not log share activity.' });
  }
};
