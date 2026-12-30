import test from 'node:test';
import assert from 'node:assert/strict';
import {
  withEffectiveStaffPermissions,
  withEffectiveStaffPermissionsForList,
} from '../netlify/functions/shared/staff-role-permissions.mjs';

test('existing built-in Operations Manager receives an effective assignment grant without mutating source data', () => {
  const stored = {
    id: 'operations_manager',
    builtIn: true,
    active: true,
    permissions: { 'leads.read_all': true, 'leads.update_all': true },
  };
  const effective = withEffectiveStaffPermissions(stored);
  assert.equal(effective.permissions['leads.assign_staff'], true);
  assert.equal(effective.permissions['leads.read_all'], true);
  assert.equal(stored.permissions['leads.assign_staff'], undefined);
  assert.notEqual(effective, stored);
});

test('existing built-in Business Administrator receives the effective assignment grant', () => {
  const effective = withEffectiveStaffPermissions({
    id: 'business_admin', builtIn: true, permissions: { 'staff.manage': true },
  });
  assert.equal(effective.permissions['leads.assign_staff'], true);
  assert.equal(effective.permissions['staff.manage'], true);
});

test('custom roles and non-built-in documents do not inherit built-in grants', () => {
  const custom = { id: 'operations_manager', builtIn: false, permissions: {} };
  assert.equal(withEffectiveStaffPermissions(custom), custom);
  const customId = { id: 'custom_operations', builtIn: true, permissions: {} };
  assert.equal(withEffectiveStaffPermissions(customId), customId);
});

test('role-list summaries include the same effective built-in permissions as authorization', () => {
  const roles = withEffectiveStaffPermissionsForList([
    { id: 'operations_manager', builtIn: true, permissions: { 'leads.read_all': true } },
    { id: 'business_admin', builtIn: true, permissions: {} },
    { id: 'custom_role', builtIn: false, permissions: { 'leads.read_assigned': true } },
  ]);

  assert.equal(roles[0].permissions['leads.assign_staff'], true);
  assert.equal(roles[1].permissions['leads.assign_staff'], true);
  assert.equal(roles[2].permissions['leads.assign_staff'], undefined);
});
