import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertApplicantUploadStatusAllowed,
  buildPermanentObjectKey,
  buildStagingObjectKey,
  isApplicantUploadStatusAllowed,
} from '../netlify/functions/shared/upload-security.mjs';

const fileId = '11111111-1111-4111-8111-111111111111';
const attemptA = '22222222-2222-4222-8222-222222222222';
const attemptB = '33333333-3333-4333-8333-333333333333';

test('upload URL uses a temporary staging key outside the permanent private namespace', () => {
  const staging = buildStagingObjectKey(fileId);
  const permanent = buildPermanentObjectKey({
    targetType: 'lead',
    targetId: 'BFS-TEST-1234',
    kind: 'documents',
    fileId,
    attemptId: attemptA,
    extension: 'pdf',
  });
  assert.equal(staging, 'staging/uploads/' + fileId);
  assert.equal(staging.startsWith('private/'), false);
  assert.equal(permanent.startsWith('private/leads/BFS-TEST-1234/documents/'), true);
  assert.notEqual(staging, permanent);
});

test('each upload confirmation attempt receives a unique permanent destination', () => {
  const base = {
    targetType: 'application',
    targetId: 'application_123',
    kind: 'documents',
    fileId,
    extension: 'pdf',
  };
  assert.notEqual(
    buildPermanentObjectKey({ ...base, attemptId: attemptA }),
    buildPermanentObjectKey({ ...base, attemptId: attemptB }),
  );
});

test('permanent object key rejects path traversal and invalid target namespaces', () => {
  const base = { targetType: 'lead', kind: 'documents', fileId, attemptId: attemptA, extension: 'pdf' };
  assert.throws(() => buildPermanentObjectKey({ ...base, targetId: '../other' }), error => error?.status === 400);
  assert.throws(() => buildPermanentObjectKey({ ...base, targetType: 'other', targetId: 'lead-1' }), error => error?.status === 400);
  assert.throws(() => buildPermanentObjectKey({ ...base, targetId: 'lead-1', kind: 'generatedFiles' }), error => error?.status === 400);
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
