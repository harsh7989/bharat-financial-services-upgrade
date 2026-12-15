import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertLeadAssignmentActorCurrent,
  assertLeadAssigneeEligible,
  assertStaffLeadAccess,
  normalizeLeadForAssignment,
  assertStaffRoutePermission,
  validateLeadAssigneeUids,
} from '../netlify/functions/shared/access-control.mjs';

const forbidden = error => error?.status === 403;
const conflict = error => error?.status === 409;
const badRequest = error => error?.status === 400;

function assignmentManager(permissions = {}) {
  return {
    uid: 'ops-1',
    role: 'staff',
    staffRole: {
      id: 'operations_manager',
      active: true,
      leadScope: 'all',
      agentTypeScope: 'all',
      permissions: {
        'leads.read_all': true,
        'leads.assign_staff': true,
        ...permissions,
      },
    },
  };
}

function lead(overrides = {}) {
  return {
    id: 'BFS-UNIT-ASSIGN-01',
    ownerUid: 'system-owner',
    assignedStaffUids: [],
    agentType: 'csc',
    ...overrides,
  };
}

function eligibleEmployee(overrides = {}) {
  return {
    authRole: 'staff',
    claimsStaffRoleId: 'verification_officer',
    disabled: false,
    emailVerified: true,
    accessActive: true,
    accessRoleId: 'verification_officer',
    staffRole: {
      id: 'verification_officer',
      active: true,
      agentTypeScope: 'all',
      leadScope: 'assigned',
      permissions: { 'leads.read_assigned': true, 'verification.read': true, 'verification.create': true },
    },
    ...overrides,
  };
}

function validAssignmentActor(overrides = {}) {
  const role = {
    id: 'operations_manager',
    builtIn: true,
    active: true,
    permissions: { 'leads.assign_staff': true },
  };
  const user = {
    uid: 'ops-1',
    role: 'staff',
    staffRoleId: 'operations_manager',
    claims: { auth_time: 200 },
  };
  const access = { active: true, roleId: 'operations_manager', validAfter: 199 };
  return {
    user: { ...user, ...(overrides.user || {}) },
    access: { ...access, ...(overrides.access || {}) },
    staffRole: { ...role, ...(overrides.staffRole || {}) },
  };
}

test('current active Operations Manager session retains lead assignment permission', () => {
  const actor = validAssignmentActor();
  assert.equal(assertLeadAssignmentActorCurrent(actor.user, actor.access, actor.staffRole), true);
});

test('assignment actor is rejected after suspension, role change or session cutoff', () => {
  const suspended = validAssignmentActor({ access: { active: false } });
  assert.throws(() => assertLeadAssignmentActorCurrent(suspended.user, suspended.access, suspended.staffRole), forbidden);

  const changedRole = validAssignmentActor({ access: { roleId: 'lead_manager' } });
  assert.throws(() => assertLeadAssignmentActorCurrent(changedRole.user, changedRole.access, changedRole.staffRole), forbidden);

  const staleSession = validAssignmentActor({ access: { validAfter: 201 } });
  assert.throws(() => assertLeadAssignmentActorCurrent(staleSession.user, staleSession.access, staleSession.staffRole), forbidden);

  const inactiveRole = validAssignmentActor({ staffRole: { active: false } });
  assert.throws(() => assertLeadAssignmentActorCurrent(inactiveRole.user, inactiveRole.access, inactiveRole.staffRole), forbidden);
});

test('an existing built-in Operations Manager receives the assignment policy without a document write', () => {
  const persistedRole = {
    id: 'operations_manager',
    builtIn: true,
    active: true,
    permissions: { 'leads.read_all': true, 'leads.update_all': true },
  };
  const actor = validAssignmentActor({ staffRole: persistedRole });
  assert.equal(assertLeadAssignmentActorCurrent(actor.user, actor.access, actor.staffRole), true);
  assert.equal(persistedRole.permissions['leads.assign_staff'], undefined);
});

test('a custom or non-built-in role cannot inherit the built-in assignment policy', () => {
  const actor = validAssignmentActor({
    staffRole: {
      id: 'operations_manager',
      builtIn: false,
      active: true,
      permissions: {},
    },
  });
  assert.throws(() => assertLeadAssignmentActorCurrent(actor.user, actor.access, actor.staffRole), forbidden);
});

test('dedicated lead assignment permission allows the assignment route', () => {
  const manager = assignmentManager();
  assert.equal(assertStaffRoutePermission(manager, 'manage-lead-assignment'), true);
});

test('staff without lead assignment permission cannot use the assignment route', () => {
  const manager = assignmentManager({ 'leads.assign_staff': false });
  assert.throws(() => assertStaffRoutePermission(manager, 'manage-lead-assignment'), forbidden);
});

test('assignment permission does not bypass the manager lead visibility scope', () => {
  const manager = assignmentManager({
    'leads.read_all': false,
    'leads.read_assigned': true,
  });
  const anotherLead = lead({ assignedStaffUids: ['someone-else'] });
  assert.throws(
    () => assertStaffLeadAccess(manager, anotherLead, 'leads.assign_staff'),
    forbidden
  );
  const assignedLead = lead({ assignedStaffUids: ['ops-1'] });
  assert.doesNotThrow(() => assertStaffLeadAccess(manager, assignedLead, 'leads.assign_staff'));
});

test('active verified Verification Officer can be assigned to an in-scope CSC lead', () => {
  assert.equal(assertLeadAssigneeEligible(eligibleEmployee(), lead()), true);
});

test('active verified Banking Sales employee can be assigned to a Banking Sales lead', () => {
  const employee = eligibleEmployee({
    accessRoleId: 'sales_manager',
    claimsStaffRoleId: 'sales_manager',
    staffRole: {
      id: 'sales_manager',
      active: true,
      agentTypeScope: 'sales',
      permissions: { 'leads.read_assigned': true },
    },
  });
  assert.equal(assertLeadAssigneeEligible(employee, lead({ agentType: 'sales' })), true);
});

test('employees with company-wide lead access do not need or receive explicit assignments', () => {
  const companyWide = eligibleEmployee({
    staffRole: {
      id: 'lead_manager',
      active: true,
      agentTypeScope: 'all',
      permissions: { 'leads.read_assigned': true, 'leads.read_all': true },
    },
  });
  assert.throws(() => assertLeadAssigneeEligible(companyWide, lead()), conflict);
});

test('programme scope prevents assigning CSC-only or Sales-only employees to the wrong programme', () => {
  const salesOnly = eligibleEmployee({
    accessRoleId: 'sales_manager',
    claimsStaffRoleId: 'sales_manager',
    staffRole: {
      id: 'sales_manager',
      active: true,
      agentTypeScope: 'sales',
      permissions: { 'leads.read_assigned': true },
    },
  });
  assert.throws(() => assertLeadAssigneeEligible(salesOnly, lead()), conflict);

  const cscOnly = eligibleEmployee({
    accessRoleId: 'csc_manager',
    claimsStaffRoleId: 'csc_manager',
    staffRole: {
      id: 'csc_manager',
      active: true,
      agentTypeScope: 'csc',
      permissions: { 'leads.read_assigned': true },
    },
  });
  assert.throws(() => assertLeadAssigneeEligible(cscOnly, lead({ agentType: 'sales' })), conflict);
});

test('employee must be active, verified and have matching current staff access and claims', () => {
  assert.throws(() => assertLeadAssigneeEligible(eligibleEmployee({ disabled: true }), lead()), conflict);
  assert.throws(() => assertLeadAssigneeEligible(eligibleEmployee({ emailVerified: false }), lead()), conflict);
  assert.throws(() => assertLeadAssigneeEligible(eligibleEmployee({ accessActive: false }), lead()), conflict);
  assert.throws(() => assertLeadAssigneeEligible(eligibleEmployee({ claimsStaffRoleId: 'old-role' }), lead()), conflict);
  assert.throws(() => assertLeadAssigneeEligible(eligibleEmployee({
    staffRole: { ...eligibleEmployee().staffRole, active: false },
  }), lead()), conflict);
  assert.throws(() => assertLeadAssigneeEligible(eligibleEmployee({
    staffRole: { id: 'verification_officer', agentTypeScope: 'all', permissions: { 'leads.read_assigned': true } },
  }), lead()), conflict);
});

test('agents, applicants and employees without lead-read permission cannot be assigned', () => {
  assert.throws(() => assertLeadAssigneeEligible(eligibleEmployee({ authRole: 'agent' }), lead()), conflict);
  assert.throws(() => assertLeadAssigneeEligible(eligibleEmployee({
    staffRole: { ...eligibleEmployee().staffRole, permissions: {} },
  }), lead()), conflict);
});

test('legacy or unknown lead programme is normalized to CSC before assignment is persisted', () => {
  assert.equal(normalizeLeadForAssignment(lead({ agentType: 'legacy-value' })).agentType, 'csc');
  assert.equal(normalizeLeadForAssignment({ id: 'legacy-no-agent-type' }).agentType, 'csc');
  assert.equal(normalizeLeadForAssignment(lead({ agentType: 'sales' })).agentType, 'sales');
});

test('legacy or unknown lead programme defaults to CSC for assignment eligibility', () => {
  const cscEmployee = eligibleEmployee({
    accessRoleId: 'csc_manager',
    claimsStaffRoleId: 'csc_manager',
    staffRole: {
      id: 'csc_manager',
      active: true,
      agentTypeScope: 'csc',
      permissions: { 'leads.read_assigned': true },
    },
  });
  assert.equal(assertLeadAssigneeEligible(cscEmployee, lead({ agentType: 'legacy-value' })), true);
});

test('assignment list accepts zero to ten unique Firebase user IDs', () => {
  assert.deepEqual(validateLeadAssigneeUids([]), []);
  assert.deepEqual(validateLeadAssigneeUids(['staff-a', 'staff-b']), ['staff-a', 'staff-b']);
  assert.equal(validateLeadAssigneeUids(Array.from({ length: 10 }, (_, index) => `staff-${index}`)).length, 10);
});

test('assignment list rejects invalid, duplicate and more than ten employee IDs', () => {
  assert.throws(() => validateLeadAssigneeUids(null), badRequest);
  assert.throws(() => validateLeadAssigneeUids(['staff-a', 'staff-a']), badRequest);
  assert.throws(() => validateLeadAssigneeUids(['']), badRequest);
  assert.throws(() => validateLeadAssigneeUids(['x'.repeat(129)]), badRequest);
  assert.throws(() => validateLeadAssigneeUids(Array.from({ length: 11 }, (_, index) => `staff-${index}`)), badRequest);
});

test('assigned-staff lead updates are denied when assignment is revoked before the transaction commits', async () => {
  const { assertCurrentStaffLeadMutation } = await import('../netlify/functions/shared/access-control.mjs');
  const user = {
    uid: 'verification-uid',
    role: 'staff',
    staffRoleId: 'verification_officer',
    claims: { auth_time: 200 },
    staffRole: { id: 'verification_officer', active: true, permissions: { 'leads.update_assigned': true, 'leads.read_assigned': true }, agentTypeScope: 'all' },
  };
  const access = { active: true, roleId: 'verification_officer', validAfter: 199 };
  const role = { id: 'verification_officer', active: true, permissions: { 'leads.update_assigned': true, 'leads.read_assigned': true }, agentTypeScope: 'all' };
  assert.throws(() => assertCurrentStaffLeadMutation(
    user, access, role, lead({ assignedStaffUids: [] }), 'leads.update_assigned'
  ), forbidden);
  assert.doesNotThrow(() => assertCurrentStaffLeadMutation(
    user, access, role, lead({ assignedStaffUids: ['verification-uid'] }), 'leads.update_assigned'
  ));
  assert.throws(() => assertCurrentStaffLeadMutation(
    user, { ...access, active: false }, role, lead({ assignedStaffUids: ['verification-uid'] }), 'leads.update_assigned'
  ), forbidden);
});

test('application reviewers need a fresh active session, live review grant and matching programme inside the transaction', async () => {
  const { assertCurrentStaffApplicationReview } = await import('../netlify/functions/shared/access-control.mjs');
  const user = {
    uid: 'reviewer-uid',
    role: 'staff',
    staffRoleId: 'operations_manager',
    claims: { auth_time: 200 },
  };
  const access = { active: true, roleId: 'operations_manager', validAfter: 199 };
  const role = {
    id: 'operations_manager',
    active: true,
    agentTypeScope: 'all',
    permissions: { 'applications.review': true },
  };
  assert.equal(assertCurrentStaffApplicationReview(user, access, role, { agentType: 'csc' }), true);
  assert.throws(() => assertCurrentStaffApplicationReview(user, { ...access, active: false }, role, { agentType: 'csc' }), forbidden);
  assert.throws(() => assertCurrentStaffApplicationReview(user, access, { ...role, active: false }, { agentType: 'csc' }), forbidden);
  assert.throws(() => assertCurrentStaffApplicationReview(user, access, { ...role, permissions: {} }, { agentType: 'csc' }), forbidden);
  assert.throws(() => assertCurrentStaffApplicationReview(user, access, { ...role, agentTypeScope: 'sales' }, { agentType: 'csc' }), forbidden);
});
