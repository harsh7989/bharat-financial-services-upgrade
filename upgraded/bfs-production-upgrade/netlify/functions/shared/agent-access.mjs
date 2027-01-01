export function isAgentSuspended({ userProfile, agentProfile } = {}) {
  return [userProfile, agentProfile].some(profile => (
    profile?.status === 'suspended'
    || profile?.authEnforcementPending === true
    || profile?.reactivationPending === true
  ));
}
