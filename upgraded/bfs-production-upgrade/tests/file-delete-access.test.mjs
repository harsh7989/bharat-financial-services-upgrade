import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertFileDeleteKind,
  assertStaffLeadAccess,
  assertStaffRoutePermission,
} from '../netlify/functions/shared/access-control.mjs';

const staff = permissions => ({
  uid: 'staff-1',
  role: 'staff',
  staffRole: {
    agentTypeScope: 'all',
    leadScope: 'assigned',
    permissions,
  },
});
const admin = { role: 'admin' };
const lead = ownerUid => ({ id: 'BFS-UNIT-TEST-01', ownerUid, assignedStaffUids: [ownerUid], agentType: 'csc' });
const forbidden = error => error?.status === 403;

test('staff with files.delete passes the route permission and may delete accessible customer documents', () => {
  const user = staff({ 'files.read': true, 'files.delete': true, 'leads.read_assigned': true });
  assert.equal(assertStaffRoutePermission(user, 'delete-lead-file'), true);
  assert.equal(assertStaffLeadAccess(user, lead(user.uid), 'files.delete'), true);
  assert.equal(assertFileDeleteKind(user, 'documents'), true);
});

test('files.delete does not bypass lead assignment or programme scope', () => {
  const user = staff({ 'files.delete': true, 'leads.read_assigned': true });
  assert.throws(() => assertStaffLeadAccess(user, lead('another-staff'), 'files.delete'), forbidden);
  const cscOnly = { ...user, staffRole: { ...user.staffRole, agentTypeScope: 'csc' } };
  assert.throws(() => assertStaffLeadAccess(cscOnly, { ...lead(user.uid), agentType: 'sales' }, 'files.delete'), forbidden);
});

test('staff cannot delete generated PDFs or administrator visit photographs', () => {
  const user = staff({ 'files.delete': true, 'leads.read_assigned': true });
  assert.throws(() => assertFileDeleteKind(user, 'generatedFiles'), forbidden);
  assert.throws(() => assertFileDeleteKind(user, 'visitImages'), forbidden);
});

test('files.delete without files.read is denied at the backend', () => {
  const user = staff({ 'files.delete': true, 'leads.read_assigned': true });
  assert.throws(() => assertFileDeleteKind(user, 'documents'), forbidden);
});

test('staff without files.delete cannot invoke the delete route or delete customer documents', () => {
  const user = staff({ 'files.read': true, 'leads.read_assigned': true });
  assert.throws(() => assertStaffRoutePermission(user, 'delete-lead-file'), forbidden);
  assert.throws(() => assertFileDeleteKind(user, 'documents'), forbidden);
  assert.throws(() => assertFileDeleteKind(staff({}), 'documents'), forbidden);
});

test('System Owner retains all existing file-deletion capabilities', () => {
  assert.equal(assertFileDeleteKind(admin, 'documents'), true);
  assert.equal(assertFileDeleteKind(admin, 'generatedFiles'), true);
  assert.equal(assertFileDeleteKind(admin, 'visitImages'), true);
});

test('non-staff, non-admin roles cannot use the staff file-delete path', () => {
  assert.throws(() => assertFileDeleteKind({ role: 'agent' }, 'documents'), forbidden);
});
