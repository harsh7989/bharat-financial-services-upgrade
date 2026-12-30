import test from 'node:test';
import assert from 'node:assert/strict';
import { filterWorkspaceLeads, isWorkspaceLeadVisible } from '../netlify/functions/shared/workspace-leads.mjs';
import { assertStaffRoutePermission } from '../netlify/functions/shared/access-control.mjs';

const lead = (id, overrides = {}) => ({
  id,
  ownerUid: 'origin-user',
  assignedStaffUids: [],
  agentType: 'csc',
  date: 1,
  ...overrides,
});
const officer = (overrides = {}) => ({
  uid: 'verification-uid',
  role: 'staff',
  staffRole: {
    active: true,
    agentTypeScope: 'all',
    permissions: { 'leads.read_assigned': true },
  },
  ...overrides,
});

test('assigned-only staff can read only owned or explicitly assigned leads', () => {
  const visible = filterWorkspaceLeads(officer(), [
    { id: 'BFS-OWNED-01', data: lead('BFS-OWNED-01', { ownerUid: 'verification-uid' }) },
    { id: 'BFS-ASSIGNED-01', data: lead('BFS-ASSIGNED-01', { assignedStaffUids: ['verification-uid'] }) },
    { id: 'BFS-OTHER-01', data: lead('BFS-OTHER-01') },
  ]);
  assert.deepEqual(visible.map(item => item.id).sort(), ['BFS-ASSIGNED-01', 'BFS-OWNED-01']);
});

test('assigned staff cannot see leads assigned to another employee', () => {
  assert.equal(isWorkspaceLeadVisible(officer(), lead('BFS-OTHER-01', {
    assignedStaffUids: ['another-uid'],
  })), false);
});

test('programme-restricted staff cannot see a lead from another programme', () => {
  const cscOfficer = officer({
    staffRole: {
      agentTypeScope: 'csc',
      permissions: { 'leads.read_assigned': true },
    },
  });
  assert.equal(isWorkspaceLeadVisible(cscOfficer, lead('BFS-SALES-01', {
    assignedStaffUids: ['verification-uid'],
    agentType: 'sales',
  })), false);
  assert.equal(isWorkspaceLeadVisible(cscOfficer, lead('BFS-LEGACY-CSC-01', {
    assignedStaffUids: ['verification-uid'],
    agentType: undefined,
  })), true);
});

test('read-all permission still respects programme scope', () => {
  const cscManager = officer({
    staffRole: {
      agentTypeScope: 'csc',
      permissions: { 'leads.read_all': true, 'leads.read_assigned': true },
    },
  });
  assert.equal(isWorkspaceLeadVisible(cscManager, lead('BFS-CSC-01')), true);
  assert.equal(isWorkspaceLeadVisible(cscManager, lead('BFS-SALES-01', { agentType: 'sales' })), false);
});

test('agents can read only leads they own; other roles receive no lead records', () => {
  const agent = { uid: 'agent-uid', role: 'agent' };
  assert.equal(isWorkspaceLeadVisible(agent, lead('BFS-OWNED-01', { ownerUid: 'agent-uid' })), true);
  assert.equal(isWorkspaceLeadVisible(agent, lead('BFS-ASSIGNED-01', {
    assignedStaffUids: ['agent-uid'],
  })), false);
  assert.equal(isWorkspaceLeadVisible({ uid: 'applicant', role: 'applicant' }, lead('BFS-01')), false);
});

test('workspace responses remove the private legacy internal field and normalize timestamps', () => {
  const visible = filterWorkspaceLeads(officer({
    role: 'admin',
  }), [
    { id: 'BFS-PRIVATE-01', data: lead('BFS-PRIVATE-01', {
      internal: 'admin-only note',
      createdAt: { _seconds: 123 },
      date: undefined,
    }) },
  ]);
  assert.equal(visible[0].internal, undefined);
  assert.equal(visible[0].date, 123000);
});

test('assigned-read staff can call the secure workspace list route; roles without read access cannot', () => {
  assert.doesNotThrow(() => assertStaffRoutePermission({
    role: 'staff',
    staffRole: officer().staffRole,
  }, 'list-workspace-leads'));
  assert.throws(() => assertStaffRoutePermission({
    role: 'staff',
    staffRole: { id: 'finance_officer', active: true, permissions: {} },
  }, 'list-workspace-leads'), error => error?.status === 403);
});
