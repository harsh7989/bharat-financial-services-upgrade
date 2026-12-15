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
