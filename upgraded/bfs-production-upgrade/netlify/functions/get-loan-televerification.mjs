import { db } from './shared/admin.mjs';
import { requireUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { agentTypeLabel, normalizeAgentType } from './shared/agent-types.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';
import { rateLimit } from './shared/rate-limit.mjs';

function millis(value) {
  if (typeof value?.toMillis === 'function') return value.toMillis();
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  return null;
}

function istDate(value) {
  const millisValue = millis(value);
  if (!Number.isFinite(millisValue)) return '';
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(millisValue));
}

function employmentType(value) {
  const text = String(value || '').toLowerCase();
  if (text.includes('self') || text.includes('business')) return 'self_employed';
  if (text.includes('gov')) return 'salaried_government';
  if (text.includes('salary') || text.includes('salaried')) return 'salaried_private';
  return '';
}

export default async request => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const user = await requireUser(request, ['admin','agent','staff']);
    await rateLimit(user, 'get-loan-televerification', 90, 15 * 60 * 1000);
    const url = new URL(request.url);
    const leadId = String(url.searchParams.get('leadId') || '').trim();
    const { ref, lead } = await getLeadForUser(user, leadId, 'televerification.read');

    const creatorUid = typeof lead.ownerUid === 'string' ? lead.ownerUid : '';
    const [creatorUserSnap, creatorAgentSnap, formSnap, revisionsSnap, pdfsSnap] = await Promise.all([
      creatorUid ? db.collection('users').doc(creatorUid).get() : Promise.resolve(null),
      creatorUid ? db.collection('agentProfiles').doc(creatorUid).get() : Promise.resolve(null),
      ref.collection('loanTeleverification').doc('current').get(),
      ref.collection('loanTeleverification').orderBy('revision','desc').limit(21).get(),
      (user.role === 'admin' || user.role === 'agent' || user.staffRole?.permissions?.['televerification.export'] === true)
        ? ref.collection('televerificationPdfs').orderBy('createdAt','desc').limit(10).get()
        : Promise.resolve(null),
    ]);

    const creator = creatorUserSnap?.exists ? creatorUserSnap.data() : {};
    const creatorAgent = creatorAgentSnap?.exists ? creatorAgentSnap.data() : {};
    const submittedByRole = String(lead.submittedByRole || creator.role || 'admin');
    const agentType = normalizeAgentType(lead.agentType);
    const sourceName = String(
      creatorAgent.displayName || creator.displayName || lead.submittedBy || 'BFS team member'
    ).slice(0,100);
    const agentId = submittedByRole === 'agent'
      ? String(creatorAgent.agentId || creator.agentId || (creatorUid === user.uid ? user.claims?.agentId : '') || '')
      : '';
    const source = {
      sourceType: 'Bharat Financial Services',
      programme: agentTypeLabel(agentType),
      subSourceType: submittedByRole === 'agent'
        ? agentTypeLabel(agentType)
        : submittedByRole === 'staff' ? 'BFS Staff' : 'Direct / BFS Administrator',
      submitterName: sourceName,
      submitterRole: submittedByRole,
      agentCode: agentId || null,
      leadReference: leadId,
      loginDate: istDate(lead.createdAt || lead.date),
      formReference: 'TV-' + leadId,
    };
    const prefill = {
      applicant: { name: String(lead.name || '') },
      contact: {
        primaryMobile: String(lead.mobile || ''),
        alternateMobile: String(lead.alt || ''),
      },
      address: { city: String(lead.city || ''), state: String(lead.state || '') },
      employment: {
        type: employmentType(lead.employment),
        netMonthlyIncome: Number(lead.income) > 0 ? Number(lead.income) : null,
      },
      loan: {
        product: String(lead.loan || ''),
        requestedAmount: Number(lead.amount) > 0 ? Number(lead.amount) : null,
      },
    };
    const current = formSnap.exists ? formSnap.data() : null;
    const canUpdateOutcome = user.role === 'admin' || user.staffRole?.permissions?.['televerification.outcome_update'] === true;
    const visibleCurrent = current ? {
      ...current,
      form: {
        ...(current.form || {}),
        postSanction: canUpdateOutcome ? (current.form?.postSanction || {}) : {},
      },
    } : null;
    const history = revisionsSnap.docs.filter(doc => doc.data().recordType === 'revision').map(doc => {
      const data = doc.data();
      return {
        id: doc.id,
        revision: data.revision,
        formStatus: data.formStatus,
        changedFields: Array.isArray(data.changedFields) ? data.changedFields : [],
        actorName: data.actorName || '',
        actorRole: data.actorRole || '',
        createdAt: millis(data.createdAt),
      };
    }).sort((a, b) => Number(b.revision || 0) - Number(a.revision || 0)).slice(0, 20);
    const pdfs = (pdfsSnap?.docs || []).map(doc => {
      const data = doc.data();
      return {
        id: doc.id,
        fileName: data.fileName || 'Telephone-Verification-Form.pdf',
        revision: data.revision || null,
        createdAt: millis(data.createdAt),
        createdByName: data.createdByName || '',
      };
    });

    return json(200, {
      ok: true,
      schemaVersion: 1,
      leadId,
      source: current?.sourceSnapshot || source,
      prefill,
      current: visibleCurrent,
      history,
      pdfs,
      permissions: {
        canRead: user.role === 'admin' || user.role === 'agent' || user.staffRole?.permissions?.['televerification.read'] === true,
        canCreate: user.role === 'admin' || user.role === 'agent' || user.staffRole?.permissions?.['televerification.create'] === true,
        canUpdate: user.role === 'admin' || user.role === 'agent' || user.staffRole?.permissions?.['televerification.update'] === true,
        canUpdateOutcome,
        canExport: user.role === 'admin' || user.role === 'agent' || user.staffRole?.permissions?.['televerification.export'] === true,
      },
    });
  } catch (error) {
    console.error('get-loan-televerification', error);
    return json(errorStatus(error), { error: error.message || 'Could not load the loan tele-verification form.' });
  }
};
