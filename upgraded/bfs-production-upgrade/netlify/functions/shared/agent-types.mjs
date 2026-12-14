export const normalizeAgentType = value => value === 'sales' ? 'sales' : 'csc';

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
