import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertFileDeleteKind,
  assertCurrentStaffFileAccess,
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

test('file deletion commit rechecks live session, both file permissions, assignment and programme', () => {
  const user = { uid:'staff-1', role:'staff', staffRoleId:'verification_officer', claims:{auth_time:200} };
  const access = { active:true, roleId:'verification_officer', validAfter:199 };
  const role = { id:'verification_officer', active:true, agentTypeScope:'all',
    permissions:{'files.read':true,'files.delete':true,'leads.read_assigned':true} };
  assert.equal(assertCurrentStaffFileAccess(user,access,role,'lead',lead(user.uid),'documents'),true);
  assert.throws(()=>assertCurrentStaffFileAccess(user,{...access,active:false},role,'lead',lead(user.uid),'documents'),forbidden);
  assert.throws(()=>assertCurrentStaffFileAccess(user,access,{...role,permissions:{...role.permissions,'files.read':false}},'lead',lead(user.uid),'documents'),forbidden);
  assert.throws(()=>assertCurrentStaffFileAccess(user,access,{...role,permissions:{...role.permissions,'files.delete':false}},'lead',lead(user.uid),'documents'),forbidden);
  assert.throws(()=>assertCurrentStaffFileAccess(user,access,role,'lead',lead('another-staff'),'documents'),forbidden);
  assert.throws(()=>assertCurrentStaffFileAccess(user,access,{...role,agentTypeScope:'csc'},'lead',{...lead(user.uid),agentType:'sales'},'documents'),forbidden);
  assert.throws(()=>assertCurrentStaffFileAccess(user,access,role,'lead',lead(user.uid),'visitImages'),forbidden);
  assert.equal(assertCurrentStaffFileAccess(user,access,role,'application',{agentType:'csc'},'documents'),true);
  assert.throws(()=>assertCurrentStaffFileAccess(user,access,{...role,agentTypeScope:'sales'},'application',{agentType:'csc'},'documents'),forbidden);
});
