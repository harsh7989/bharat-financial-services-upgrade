import test from 'node:test';
import assert from 'node:assert/strict';
import { assertFileDeleteKind } from '../netlify/functions/shared/access-control.mjs';

const staff = permissions => ({
  role: 'staff',
  staffRole: { permissions },
});
const admin = { role: 'admin' };
const forbidden = error => error?.status === 403;

test('staff with files.delete may delete customer document attachments', () => {
  assert.equal(assertFileDeleteKind(staff({ 'files.delete': true }), 'documents'), true);
});

test('staff cannot delete generated PDFs or administrator visit photographs', () => {
  const user = staff({ 'files.delete': true });
  assert.throws(() => assertFileDeleteKind(user, 'generatedFiles'), forbidden);
  assert.throws(() => assertFileDeleteKind(user, 'visitImages'), forbidden);
});

test('staff without files.delete cannot delete even customer documents', () => {
  assert.throws(() => assertFileDeleteKind(staff({ 'files.read': true }), 'documents'), forbidden);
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
