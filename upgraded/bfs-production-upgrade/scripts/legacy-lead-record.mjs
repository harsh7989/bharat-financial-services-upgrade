export function normalizeLegacyAgentType(value) {
  return value === 'sales' ? 'sales' : 'csc';
}

export function needsLegacyAgentTypeNormalization(value) {
  return value !== 'sales' && value !== 'csc';
}

export function prepareLegacyLeadRecord(old, ownerUid, fallbackCreatedAt) {
  // Legacy staff assignments are authorization grants, not trusted import data.
  // Rebuild them only through the current staff-assignment workflow.
  const {
    internal: legacyInternal,
    assignedStaffUids: _legacyAssignedStaffUids,
    assignedStaffUid: _legacyAssignedStaffUid,
    ...publicFields
  } = old;
  const rawDate = Number(old.date);
  const createdAt = old.date !== undefined && old.date !== null && Number.isFinite(rawDate)
    ? new Date(rawDate)
    : fallbackCreatedAt;

  return {
    lead: {
      ...publicFields,
      id: String(old.id || ''),
      agentType: normalizeLegacyAgentType(old.agentType),
      ownerUid,
      username: old.username || '',
      amount: Number(old.amount) || 0,
      income: Number(old.income) || 0,
      createdAt,
    },
    internalNote: typeof legacyInternal === 'string' && legacyInternal.trim().length > 0
      ? legacyInternal
      : '',
  };
}
