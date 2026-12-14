import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertAdminRole,
  assertStaffLeadAccess,
  assertStaffRoutePermission,
  requireAdminUser,
} from '../netlify/functions/shared/access-control.mjs';

function staffUser(uid, permissions, overrides = {}) {
  return {
    uid,
    email: `${uid}@example.test`,
    role: 'staff',
    staffRole: {
      id: 'unit_test_role',
      agentTypeScope: 'all',
      leadScope: 'assigned',
      permissions,
      ...overrides.staffRole,
    },
  };
}

function assignedLead(uid) {
  return {
    id: 'BFS-UNIT-TEST-01',
    ownerUid: uid,
    assignedStaffUids: [uid],
    agentType: 'csc',
  };
}

// Firebase Admin Auth is mocked at the token-verification boundary. No
// Firebase SDK initialization, service-account JSON or live project is used.
function mockFirebaseAdmin(user) {
  const adminAuth = {
    verifyIdToken: mock.fn(async token => {
      assert.equal(token, 'unit-test-token');
      return structuredClone(user);
    }),
  };

  async function requireUser(request, allowedRoles) {
    const decoded = await adminAuth.verifyIdToken(request.token, true);
    if (!allowedRoles.includes(decoded.role)) {
      throw Object.assign(new Error('You do not have permission to perform this action.'), { status: 403 });
    }
    if (decoded.role === 'staff') {
      assertStaffRoutePermission(decoded, request.endpoint);
    }
    return decoded;
  }

  return { adminAuth, requireUser };
}

const request = endpoint => ({ token: 'unit-test-token', endpoint });
const assertForbidden = promise => assert.rejects(promise, error => error?.status === 403);

test('Verification Officer can load questions, read history and save on an assigned lead', async () => {
  const user = staffUser('verifier-1', {
    'leads.read_assigned': true,
    'verification.read': true,
    'verification.create': true,
  });
  const firebase = mockFirebaseAdmin(user);
  const verified = await firebase.requireUser(request('list-verification-questions'), ['admin', 'staff']);
  assert.equal(firebase.adminAuth.verifyIdToken.mock.calls.length, 1);
  assertStaffLeadAccess(verified, assignedLead(verified.uid), 'verification.read');
  assertStaffLeadAccess(verified, assignedLead(verified.uid), 'verification.create');
  assert.doesNotThrow(() => assertStaffRoutePermission(verified, 'list-telephone-verifications'));
  assert.doesNotThrow(() => assertStaffRoutePermission(verified, 'save-telephone-verification'));
});

test('read-only staff can read verification history but cannot save', async () => {
  const user = staffUser('reader-1', {
    'leads.read_assigned': true,
    'verification.read': true,
  });
  const firebase = mockFirebaseAdmin(user);
  const verified = await firebase.requireUser(request('list-telephone-verifications'), ['admin', 'staff']);
  assertStaffLeadAccess(verified, assignedLead(verified.uid), 'verification.read');
  await assertForbidden(firebase.requireUser(request('save-telephone-verification'), ['admin', 'staff']));
  await assertForbidden(Promise.resolve().then(() =>
    assertStaffLeadAccess(verified, assignedLead(verified.uid), 'verification.create')));
});

test('staff with no verification permissions receive 403 for questions, history and save', async () => {
  const user = staffUser('staff-1', { 'leads.read_assigned': true });
  const firebase = mockFirebaseAdmin(user);
  for (const endpoint of ['list-verification-questions','list-telephone-verifications','save-telephone-verification']) {
    await assertForbidden(firebase.requireUser(request(endpoint), ['admin', 'staff']));
  }
});

test('verification.create alone can load active questions and save, but cannot read history', async () => {
  const user = staffUser('creator-1', {
    'leads.read_assigned': true,
    'verification.create': true,
  });
  const firebase = mockFirebaseAdmin(user);
  const verified = await firebase.requireUser(request('list-verification-questions'), ['admin', 'staff']);
  assert.doesNotThrow(() => assertStaffLeadAccess(verified, assignedLead(verified.uid), 'verification.create'));
  assert.doesNotThrow(() => assertStaffRoutePermission(verified, 'save-telephone-verification'));
  await assertForbidden(firebase.requireUser(request('list-telephone-verifications'), ['admin', 'staff']));
});

test('verification permissions do not allow access to an unassigned lead', async () => {
  const user = staffUser('verifier-2', {
    'leads.read_assigned': true,
    'verification.read': true,
    'verification.create': true,
  });
  const firebase = mockFirebaseAdmin(user);
  const verified = await firebase.requireUser(request('list-telephone-verifications'), ['admin', 'staff']);
  const anotherUsersLead = assignedLead('another-user');
  await assertForbidden(Promise.resolve().then(() =>
    assertStaffLeadAccess(verified, anotherUsersLead, 'verification.read')));
  await assertForbidden(Promise.resolve().then(() =>
    assertStaffLeadAccess(verified, anotherUsersLead, 'verification.create')));
});

test('legacy leads without agentType default to CSC for programme-scoped staff', () => {
  const legacyLead = {
    id: 'BFS-LEGACY-01',
    ownerUid: 'sales-user',
    assignedStaffUids: ['sales-user'],
  };

  const salesUser = staffUser('sales-user', {
    'leads.read_assigned': true,
    'leads.update_assigned': true,
  }, { staffRole: { agentTypeScope: 'sales' } });

  assert.throws(
    () => assertStaffLeadAccess(salesUser, legacyLead, 'leads.read'),
    error => error?.status === 403,
    'Sales-scoped staff must not read an assigned legacy CSC lead'
  );
  assert.throws(
    () => assertStaffLeadAccess(salesUser, legacyLead, 'leads.update_assigned'),
    error => error?.status === 403,
    'Sales-scoped staff must not update an assigned legacy CSC lead'
  );

  const cscUser = staffUser('csc-user', {
    'leads.read_assigned': true,
    'leads.update_assigned': true,
  }, { staffRole: { agentTypeScope: 'csc' } });
  const cscOwnedLegacyLead = {
    ...legacyLead,
    ownerUid: 'csc-user',
    assignedStaffUids: ['csc-user'],
  };

  assert.doesNotThrow(() =>
    assertStaffLeadAccess(cscUser, cscOwnedLegacyLead, 'leads.read'));
  assert.doesNotThrow(() =>
    assertStaffLeadAccess(cscUser, cscOwnedLegacyLead, 'leads.update_assigned'));
});

test('legacy leads with unknown agentType values also default to CSC', () => {
  const cscUser = staffUser('csc-user-2', {
    'leads.read_assigned': true,
  }, { staffRole: { agentTypeScope: 'csc' } });
  const salesUser = staffUser('sales-user-2', {
    'leads.read_assigned': true,
  }, { staffRole: { agentTypeScope: 'sales' } });
  const malformedLegacyLead = {
    id: 'BFS-LEGACY-02',
    ownerUid: 'csc-user-2',
    assignedStaffUids: ['csc-user-2', 'sales-user-2'],
    agentType: null,
  };

  assert.doesNotThrow(() =>
    assertStaffLeadAccess(cscUser, malformedLegacyLead, 'leads.read'));
  assert.throws(
    () => assertStaffLeadAccess(salesUser, malformedLegacyLead, 'leads.read'),
    error => error?.status === 403
  );
});

test('System Owner admin retains verification access regardless of staff permission arrays', async () => {
  const user = { uid: 'system-owner', email: 'owner@example.test', role: 'admin', staffRole: null };
  const firebase = mockFirebaseAdmin(user);
  const verified = await firebase.requireUser(request('list-verification-questions'), ['admin', 'staff']);
  for (const route of ['list-verification-questions','list-telephone-verifications','save-telephone-verification']) {
    assert.doesNotThrow(() => assertStaffRoutePermission(verified, route));
  }
  assertStaffLeadAccess(verified, assignedLead('someone-else'), 'verification.read');
  assertStaffLeadAccess(verified, assignedLead('someone-else'), 'verification.create');
});

test('Final PDF endpoint guard requires administrator authentication', async () => {
  const admin = mockFirebaseAdmin({ uid: 'owner', role: 'admin' });
  const user = await requireAdminUser(request('build-final-customer-file-background'), admin.requireUser);
  assert.equal(user.role, 'admin');

  const verifier = mockFirebaseAdmin(staffUser('verifier-3', {
    'leads.read_assigned': true,
    'verification.read': true,
    'verification.create': true,
  }));
  await assertForbidden(requireAdminUser(request('build-final-customer-file-background'), verifier.requireUser));
  assert.equal(verifier.adminAuth.verifyIdToken.mock.calls.length, 1);
});

test('internal-note read and write guards remain administrator-only, including legacy staff flags', async () => {
  const admin = mockFirebaseAdmin({ uid: 'owner', role: 'admin' });
  const user = await requireAdminUser(request('get-lead-internal-notes'), admin.requireUser);
  assert.equal(user.role, 'admin');

  const legacyStaff = mockFirebaseAdmin(staffUser('legacy-staff', {
    'leads.read_assigned': true,
    'leads.internal_notes': true,
  }));
  await assertForbidden(requireAdminUser(request('get-lead-internal-notes'), legacyStaff.requireUser));
  assert.throws(() => assertAdminRole({
    role: 'staff',
    staffRole: { permissions: { 'leads.internal_notes': true } },
  }), error => error?.status === 403);
});
