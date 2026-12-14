export const normalizeAgentType = (value, legacyAgent) => {
  if (value === 'sales') return 'sales';
  if (value === 'csc') return 'csc';
  return typeof legacyAgent === 'string' && legacyAgent.trim().toLowerCase() === 'sales'
    ? 'sales'
    : 'csc';
};

export const agentTypeLabel = value => normalizeAgentType(value) === 'sales'
  ? 'Banking Sales Representative'
  : 'Digital Seva Partner (CSC VLE)';

export function registrationFeeFromSettings(settings = {}, agentType = 'csc') {
  const type = normalizeAgentType(agentType);
  const raw = type === 'sales'
    ? settings.salesFee ?? 0
    : settings.cscFee ?? settings.fee ?? 499;
  const fee = Number(raw);
  if (!Number.isFinite(fee) || fee < 0 || fee > 10000) {
    throw Object.assign(new Error('The configured application fee is invalid.'), { status: 500 });
  }
  return fee;
}

// Legacy records without a recognised programme type belong to CSC, unless their old agent label explicitly identifies Sales.
export const isCanonicalAgentType = value => value === 'csc' || value === 'sales';

export const needsAgentTypeBackfill = lead => !isCanonicalAgentType(lead?.agentType);

// Keep legacy private notes out of the customer-readable lead document.
export function prepareLegacyLeadForImport(old = {}) {
  const source = old && typeof old === 'object' && !Array.isArray(old) ? old : {};
  const { internal: legacyInternal, ...lead } = source;

  return {
    lead: {
      ...lead,
      agentType: normalizeAgentType(lead.agentType, lead.agent),
    },
    internalNote: typeof legacyInternal === 'string' && legacyInternal.trim().length > 0
      ? legacyInternal
      : '',
  };
}
