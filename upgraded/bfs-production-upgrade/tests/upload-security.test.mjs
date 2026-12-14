import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertApplicantUploadStatusAllowed,
  assertFileDeletionAllowed,
  buildPermanentObjectKey,
  buildStagingObjectKey,
  isApplicantUploadStatusAllowed,
} from '../netlify/functions/shared/upload-security.mjs';

const staff = { uid: 'staff-1', role: 'staff', staffRole: { permissions: { 'files.delete': true } } };
const owner = { uid: 'owner-1', role: 'admin' };
const uuid = '11111111-1111-4111-8111-111111111111';
const attempt = '22222222-2222-4222-8222-222222222222';

test('upload URL staging key is outside the permanent private object namespace', () => {
  const stagingKey = buildStagingObjectKey(uuid);
  const permanentKey = buildPermanentObjectKey({
    targetType: 'lead', targetId: 'BFS-TEST-1234', kind: 'documents',
    fileId: uuid, attemptId: attempt, extension: 'pdf',
  });
  assert.equal(stagingKey.startsWith('staging/'), true);
  assert.equal(permanentKey.startsWith('private/leads/'), true);
  assert.notEqual(stagingKey, permanentKey);
});

test('each confirmation attempt receives a different immutable destination key', () => {
  const first = buildPermanentObjectKey({
    targetType: 'application', targetId: 'app-test', kind: 'documents',
    fileId: uuid, attemptId: attempt, extension: 'pdf',
  });
  const second = buildPermanentObjectKey({
    targetType: 'application', targetId: 'app-test', kind: 'documents',
    fileId: uuid, attemptId: '33333333-3333-4333-8333-333333333333', extension: 'pdf',
  });
  assert.notEqual(first, second);
  assert.equal(first.startsWith('private/applications/app-test/documents/'), true);
});

test('only permitted applicant application states accept document uploads', () => {
  for (const status of ['payment_pending', 'manual_verification_pending', 'additional_information_requested']) {
    assert.equal(isApplicantUploadStatusAllowed(status), true);
    assert.doesNotThrow(() => assertApplicantUploadStatusAllowed(status));
  }
  for (const status of ['account_claim_pending', 'approved', 'rejected', 'cancelled', '', undefined]) {
    assert.equal(isApplicantUploadStatusAllowed(status), false);
    assert.throws(() => assertApplicantUploadStatusAllowed(status), error => error?.status === 409);
  }
});

test('staff with files.delete can delete ordinary documents but not administrator-managed files', () => {
  assert.doesNotThrow(() => assertFileDeletionAllowed(staff, 'document'));
  for (const kind of ['visit-image', 'generated']) {
    assert.throws(() => assertFileDeletionAllowed(staff, kind), error => error?.status === 403);
  }
});

test('the System Owner can delete ordinary and administrator-managed file categories', () => {
  for (const kind of ['document', 'visit-image', 'generated']) {
    assert.doesNotThrow(() => assertFileDeletionAllowed(owner, kind));
  }
});

test('unknown file categories fail closed', () => {
  assert.throws(() => assertFileDeletionAllowed(staff, 'anything'), error => error?.status === 400);
});
