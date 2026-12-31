import { normalizeAgentType } from './agent-types.mjs';

function toMillis(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value?.toMillis === 'function') return value.toMillis();
  if (Number.isFinite(value?._seconds)) return value._seconds * 1000;
  const parsed = Date.parse(value || '');
  return Number.isFinite(parsed) ? parsed : 0;
}

export function isWorkspaceLeadVisible(user, lead = {}) {
  if (user?.role === 'admin') return true;
  if (user?.role === 'agent') return lead.ownerUid === user.uid;
  if (user?.role !== 'staff' || !user.uid) return false;

  const role = user.staffRole || {};
  const permissions = role.permissions || {};
  const scope = role.agentTypeScope || user.agentTypeScope || 'none';
  const programmeMatches = scope === 'all' || normalizeAgentType(lead.agentType) === scope;
  if (!programmeMatches) return false;

  if (permissions['leads.read_all'] === true) return true;
  if (permissions['leads.read_assigned'] !== true) return false;

  return lead.ownerUid === user.uid
    || (Array.isArray(lead.assignedStaffUids) && lead.assignedStaffUids.includes(user.uid));
}

export function serializeWorkspaceLead(id, data = {}) {
  const { internal, ...safeData } = data;
  return {
    ...safeData,
    id,
    date: toMillis(data.date || data.createdAt),
  };
}

export function filterWorkspaceLeads(user, documents = []) {
  return documents
    .map(document => serializeWorkspaceLead(document.id, document.data))
    .filter(lead => isWorkspaceLeadVisible(user, lead))
    .sort((a, b) => b.date - a.date);
}

function leadSearchFieldText(lead = {}, field = '') {
  switch (field) {
    case 'id':
    case 'lead':
      return String(lead.id || '');
    case 'name':
    case 'customer':
      return String(lead.name || '');
    case 'mobile':
    case 'phone':
      return [lead.mobile, lead.alt].filter(Boolean).join(' ');
    case 'city':
      return String(lead.city || '');
    case 'state':
      return String(lead.state || '');
    case 'loan':
    case 'product':
      return String(lead.loan || '');
    case 'status':
      return String(lead.status || '');
    case 'agent':
    case 'agentid':
      return [lead.agentId, lead.agent, lead.agentTypeLabel, lead.agentType].filter(Boolean).join(' ');
    case 'by':
    case 'uploader':
    case 'submittedby':
    case 'email':
      return [lead.submittedBy, lead.ownerEmail, lead.username, lead.ownerUid].filter(Boolean).join(' ');
    case 'role':
      return [lead.submittedByRole, lead.agentTypeLabel, lead.agent].filter(Boolean).join(' ');
    case 'assigned':
    case 'staff':
      return [
        ...(Array.isArray(lead.assignedStaffNames) ? lead.assignedStaffNames : []),
        ...(Array.isArray(lead.assignedStaffUids) ? lead.assignedStaffUids : []),
      ].filter(Boolean).join(' ');
    case 'link':
    case 'payment':
      return [
        lead.upiPayment?.linkId,
        lead.upiPayment?.orderId,
        lead.upiPayment?.status,
        lead.upiPayment?.utr,
        lead.externalPayment?.linkId,
        lead.externalPayment?.status,
        lead.externalPayment?.amountComparison,
        lead.externalPaymentLinkId,
        lead.externalPaymentStatus,
      ].filter(Boolean).join(' ');
    case 'amount':
      return String(lead.amount ?? '');
    default:
      return '';
  }
}

export function buildLeadSearchIndex(lead = {}, { includeInternalNotes = false } = {}) {
  const createdMs = toMillis(lead.date || lead.createdAt);
  const isoDate = createdMs ? new Date(createdMs).toISOString().slice(0, 10) : '';
  const monthLabel = createdMs
    ? new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date(createdMs))
    : '';
  const parts = [
    lead.id,
    lead.name,
    lead.mobile,
    lead.alt,
    lead.city,
    lead.state,
    lead.loan,
    lead.amount,
    lead.employment,
    lead.income,
    lead.status,
    lead.remarks,
    lead.agentId,
    lead.agent,
    lead.agentTypeLabel,
    lead.agentType,
    lead.submittedBy,
    lead.submittedByRole,
    lead.ownerUid,
    lead.ownerEmail,
    lead.username,
    ...(Array.isArray(lead.assignedStaffNames) ? lead.assignedStaffNames : []),
    ...(Array.isArray(lead.assignedStaffUids) ? lead.assignedStaffUids : []),
    lead.upiPayment?.linkId,
    lead.upiPayment?.orderId,
    lead.upiPayment?.status,
    lead.upiPayment?.utr,
    lead.externalPayment?.linkId,
    lead.externalPayment?.status,
    lead.externalPayment?.amountComparison,
    lead.externalPaymentLinkId,
    lead.externalPaymentStatus,
    lead.televerificationStatus,
    lead.televerificationOutcome,
    isoDate,
    monthLabel,
    includeInternalNotes ? lead.internalNotesPreview : '',
  ];
  return parts.filter(value => value !== undefined && value !== null && String(value).trim() !== '').join(' ').toLowerCase();
}

export function searchWorkspaceLeads(leads = [], rawQuery = '', { includeInternalNotes = false } = {}) {
  const query = String(rawQuery || '').trim();
  if (!query) return leads;
  const tokens = query.match(/(?:[^\s"]+|"[^"]*")+/g) || [];
  return leads.filter(lead => {
    const haystack = buildLeadSearchIndex(lead, { includeInternalNotes });
    return tokens.every(rawToken => {
      const cleaned = rawToken.replace(/^"|"$/g, '');
      const colonIdx = cleaned.indexOf(':');
      if (colonIdx > 0) {
        const key = cleaned.slice(0, colonIdx).toLowerCase();
        const value = cleaned.slice(colonIdx + 1).toLowerCase();
        const scopedText = leadSearchFieldText(lead, key).toLowerCase();
        if (scopedText || ['id','lead','name','customer','mobile','phone','city','state','loan','product','status','agent','agentid','by','uploader','submittedby','email','role','assigned','staff','link','payment','amount'].includes(key)) {
          return value ? scopedText.includes(value) : true;
        }
      }
      return haystack.includes(cleaned.toLowerCase());
    });
  });
}

