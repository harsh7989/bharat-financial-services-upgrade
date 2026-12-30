import { randomBytes, randomUUID } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { json, parseJson, safeString, badRequest, methodNotAllowed } from './shared/http.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { normalizeAgentType } from './shared/agent-types.mjs';
import {
  hashLeadCreateIdempotencyKey,
  hashLeadCreatePayload,
  validateLeadCreateIdempotencyKey,
} from './shared/lead-create-idempotency.mjs';

function serialiseLead(data = {}, leadId) {
  const millis = value => typeof value?.toMillis === 'function' ? value.toMillis() : Date.now();
  return {
    ...data,
    id: leadId,
    createdAt: millis(data.createdAt),
    updatedAt: millis(data.updatedAt),
    date: millis(data.createdAt),
  };
}

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const user = await requireUser(request, ['admin', 'agent', 'staff']);
    await rateLimit(user, 'create-lead', 50, 60 * 60 * 1000);
    const body = await parseJson(request);
    if (!body) return badRequest('Invalid request body.');

    let idempotencyKey;
    try {
      idempotencyKey = validateLeadCreateIdempotencyKey(body.idempotencyKey);
    } catch (error) {
      return badRequest(error.message, error.status || 400);
    }

    const name = safeString(body.name, 100);
    const mobile = safeString(body.mobile, 10);
    const city = safeString(body.city, 80);
    const state = safeString(body.state, 80);
    const loan = safeString(body.loan, 60);
    const amount = Number(body.amount);
    if (name.length < 2 || !/^[6-9]\d{9}$/.test(mobile)
      || (body.alt && !/^[6-9]\d{9}$/.test(String(body.alt)))
      || !city || !state || !loan || !Number.isFinite(amount)
      || amount < 10000 || amount > 100000000) {
      return badRequest('Please provide a valid name, Indian mobile number, location, loan type and loan amount.');
    }

    const profile = await db.collection('users').doc(user.uid).get();
    const agentProfile = user.role === 'agent'
      ? await db.collection('agentProfiles').doc(user.uid).get()
      : null;
    const displayName = safeString(profile.data()?.displayName || agentProfile?.data()?.displayName || user.claims.name || user.email, 100);
    const storedAgentId = safeString(
      user.role === 'agent'
        ? (user.claims.agentId || agentProfile?.data()?.agentId || profile.data()?.agentId || '')
        : '',
      64,
    );
    const isAdminCreator = user.role === 'admin';
    const isStaffCreator = user.role === 'staff';
    const agentType = user.role === 'agent'
      ? normalizeAgentType(user.claims.agentType)
      : isStaffCreator && user.agentTypeScope !== 'all'
        ? normalizeAgentType(user.agentTypeScope)
        : normalizeAgentType(body.agentType);
    const agentTypeLabel = isAdminCreator
      ? 'Administrator'
      : isStaffCreator
        ? 'BFS Staff'
        : agentType === 'sales' ? 'Banking Sales Representative' : 'Digital Seva Partner (CSC VLE)';

    const normalizedInput = {
      name,
      mobile,
      alt: safeString(body.alt, 10),
      loan,
      amount,
      city,
      state,
      employment: safeString(body.employment, 40),
      income: Math.max(0, Number(body.income) || 0),
      remarks: safeString(body.remarks, 1500),
      agentType,
    };
    const requestHash = hashLeadCreatePayload(normalizedInput);
    const requestDocumentId = hashLeadCreateIdempotencyKey(user.uid, idempotencyKey);
    const idempotencyRef = db.collection('leadCreationRequests').doc(requestDocumentId);
    const leadId = 'BFS-' + Date.now().toString(36).toUpperCase() + '-' + randomBytes(3).toString('hex').toUpperCase();
    const leadRef = db.collection('leads').doc(leadId);
    const notificationRef = db.collection('notifications').doc();
    const auditRef = db.collection('auditLogs').doc(randomUUID());
    const data = {
      id: leadId,
      ...normalizedInput,
      submittedBy: displayName,
      ownerUid: user.uid,
      ownerEmail: user.email || '',
      submittedByRole: user.role,
      ...(storedAgentId ? { agentId: storedAgentId } : {}),
      ...(isStaffCreator ? { assignedStaffUids: [user.uid] } : {}),
      agentTypeLabel,
      agent: agentTypeLabel,
      username: user.email,
      status: 'New',
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    };

    const result = await db.runTransaction(async tx => {
      const existingSnapshot = await tx.get(idempotencyRef);
      if (existingSnapshot.exists) {
        const existing = existingSnapshot.data();
        if (existing.uid !== user.uid || existing.requestHash !== requestHash) {
          throw Object.assign(new Error('This submission key was already used for different lead details. Start a new submission.'), { status: 409 });
        }
        const existingLeadRef = db.collection('leads').doc(existing.leadId);
        const existingLeadSnapshot = await tx.get(existingLeadRef);
        if (!existingLeadSnapshot.exists) {
          throw Object.assign(new Error('The original lead could not be found. Contact the System Owner before retrying.'), { status: 409 });
        }
        return { created: false, leadId: existing.leadId, lead: existingLeadSnapshot.data() };
      }

      tx.create(leadRef, data);
      tx.create(notificationRef, {
        recipientRole: 'admin',
        title: 'New lead submitted',
        message: name + ' · ' + loan + ' · Lead ' + leadId,
        leadId,
        byUid: user.uid,
        createdAt: FieldValue.serverTimestamp(),
        read: false,
      });
      tx.create(auditRef, {
        actorUid: user.uid,
        actorEmail: user.email || '',
        actorRole: user.role,
        action: 'lead.created',
        targetType: 'lead',
        targetId: leadId,
        metadata: { agentType },
        createdAt: FieldValue.serverTimestamp(),
      });
      tx.create(idempotencyRef, {
        uid: user.uid,
        requestHash,
        leadId,
        createdAt: FieldValue.serverTimestamp(),
      });
      return { created: true, leadId, lead: data };
    });

    return json(result.created ? 201 : 200, {
      ok: true,
      idempotentReplay: !result.created,
      lead: serialiseLead(result.lead, result.leadId),
    });
  } catch (error) {
    console.error('create-lead', error);
    return json(errorStatus(error), { error: error.message || 'Could not create the lead.' });
  }
};
