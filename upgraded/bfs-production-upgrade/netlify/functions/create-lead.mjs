import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { json, parseJson, safeString, badRequest, methodNotAllowed } from './shared/http.mjs';
import { audit } from './shared/audit.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { randomBytes } from 'node:crypto';
import { normalizeAgentType } from './shared/agent-types.mjs';

export default async (request) => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const user = await requireUser(request, ['admin','agent','staff']);
    await rateLimit(user, 'create-lead', 50, 60 * 60 * 1000);
    const body = await parseJson(request);
    if (!body) return badRequest('Invalid request body.');
    const name = safeString(body.name, 100);
    const mobile = safeString(body.mobile, 10);
    const city = safeString(body.city, 80);
    const state = safeString(body.state, 80);
    const loan = safeString(body.loan, 60);
    const amount = Number(body.amount);
    if (name.length < 2 || !/^[6-9]\d{9}$/.test(mobile) || (body.alt && !/^[6-9]\d{9}$/.test(String(body.alt))) || !city || !state || !loan || !Number.isFinite(amount) || amount < 10000 || amount > 100000000) {
      return badRequest('Please provide a valid name, Indian mobile number, location, loan type and loan amount.');
    }
    const leadId = `BFS-${Date.now().toString(36).toUpperCase()}-${randomBytes(3).toString('hex').toUpperCase()}`;
    const profile = await db.collection('users').doc(user.uid).get();
    const displayName = safeString(profile.data()?.displayName || user.claims.name || user.email, 100);
    const isAdminCreator = user.role === 'admin';
    const isStaffCreator = user.role === 'staff';
    const requestedAgentType = user.role === 'agent'
      ? user.claims.agentType
      : isStaffCreator && ['csc', 'sales'].includes(user.agentTypeScope)
        ? user.agentTypeScope
        : 'csc';
    const agentType = normalizeAgentType(requestedAgentType);
    const agentTypeLabel = isAdminCreator
      ? 'Administrator'
      : isStaffCreator
        ? 'BFS Staff'
        : agentType === 'sales' ? 'Banking Sales Representative' : 'Digital Seva Partner (CSC VLE)';
    const data = {
      id: leadId, name, mobile,
      alt: safeString(body.alt, 10), loan, amount,
      city, state, employment: safeString(body.employment, 40),
      income: Math.max(0, Number(body.income) || 0),
      remarks: safeString(body.remarks, 1500),
      submittedBy: displayName, ownerUid: user.uid,
      submittedByRole: user.role,
      ...(isStaffCreator ? { assignedStaffUids: [user.uid] } : {}),
      agentType,
      agentTypeLabel,
      agent: agentTypeLabel,
      username: user.email, status: 'New',
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    };
    await db.collection('leads').doc(leadId).create(data);
    await db.collection('notifications').add({
      recipientRole: 'admin', title: 'New lead submitted',
      message: `${name} · ${loan} · Lead ${leadId}`,
      leadId, byUid: user.uid, createdAt: FieldValue.serverTimestamp(), read: false,
    });
    await audit(user, 'lead.created', 'lead', leadId);
    const now=Date.now();
    return json(201, { lead: { ...data, createdAt: now, updatedAt: now, date: now } });
  } catch (error) {
    console.error('create-lead', error);
    return json(errorStatus(error), { error: error.message || 'Could not create the lead.' });
  }
};
