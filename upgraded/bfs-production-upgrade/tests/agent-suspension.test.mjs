import test from 'node:test';
import assert from 'node:assert/strict';
import { isAgentSuspended } from '../netlify/functions/shared/agent-access.mjs';

test('agent suspension fails closed while suspended or auth enforcement is pending', () => {
  assert.equal(isAgentSuspended({ agentProfile: { status: 'suspended' } }), true);
  assert.equal(isAgentSuspended({ userProfile: { authEnforcementPending: true } }), true);
  assert.equal(isAgentSuspended({ agentProfile: { reactivationPending: true } }), true);
  assert.equal(isAgentSuspended({ userProfile: { status: 'suspended' }, agentProfile: { status: 'active' } }), true);
});

test('active and legacy agent profiles without suspension markers remain usable', () => {
  assert.equal(isAgentSuspended({ userProfile: { status: 'active' }, agentProfile: { status: 'active' } }), false);
  assert.equal(isAgentSuspended({ userProfile: {}, agentProfile: null }), false);
  assert.equal(isAgentSuspended({}), false);
});
