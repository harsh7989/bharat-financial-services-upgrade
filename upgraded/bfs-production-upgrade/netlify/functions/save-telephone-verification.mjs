import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { audit } from './shared/audit.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { json, parseJson, safeString, badRequest, methodNotAllowed } from './shared/http.mjs';

export default async (request) => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const user = await requireUser(request, ['admin','staff']);
    await rateLimit(user, 'telephone-verification', 20, 60 * 60 * 1000);
    const body = await parseJson(request);
    if (!body?.leadId || !Array.isArray(body.answers)) return badRequest('Lead ID and verification answers are required.');
    const { ref } = await getLeadForUser(user, body.leadId, 'verification.create');
    const questionsSnap = await db.collection('verificationQuestions').where('active','==',true).get();
    const allowed = new Map(questionsSnap.docs.map(d => [d.id, { label: d.data().label || d.id, options: new Set((d.data().options || []).map(o => typeof o === 'string' ? o : o.value)), order: d.data().order || 100 }]));
    if (allowed.size === 0) return badRequest('No active telephone verification questions are configured.');
    const answers = [];
    const answeredIds = new Set();
    for (const item of body.answers) {
      if (!allowed.has(item.questionId) || answeredIds.has(item.questionId) || !allowed.get(item.questionId).options.has(item.answer)) return badRequest('One or more answers are missing, duplicated or invalid for the configured questionnaire.');
      answeredIds.add(item.questionId);
      answers.push({ questionId: item.questionId, questionLabel: allowed.get(item.questionId).label, questionOrder: allowed.get(item.questionId).order, answer: item.answer, remarks: safeString(item.remarks, 500) });
    }
    if (answeredIds.size !== allowed.size) return badRequest('Please answer every active verification question exactly once.');
    const status = ['Verified','Partially Verified','Rejected','Pending','Call Back Required'].includes(body.status) ? body.status : 'Pending';
    const record = {
      leadId: body.leadId, callerUid: user.uid, callerEmail: user.email,
      answers, status, remarks: safeString(body.remarks, 1500),
      createdAt: FieldValue.serverTimestamp(),
    };
    const result = await ref.collection('verifications').add(record);
    await audit(user, 'telephone-verification.created', 'lead', body.leadId, { verificationId: result.id, status });
    return json(201, { ok: true, verificationId: result.id });
  } catch (error) {
    console.error('save-telephone-verification', error);
    return json(errorStatus(error), { error: error.message || 'Could not save verification.' });
  }
};
