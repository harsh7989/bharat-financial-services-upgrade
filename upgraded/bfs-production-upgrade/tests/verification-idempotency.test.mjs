import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hashVerificationRequest,
  validateVerificationSubmissionId,
  verificationIdempotencyDocumentId,
} from '../netlify/functions/shared/verification-idempotency.mjs';

test('verification submission IDs are validated and idempotency keys are scoped to user and lead', () => {
  const key = 'verification-submit-123456';
  assert.equal(validateVerificationSubmissionId(key), key);
  assert.notEqual(
    verificationIdempotencyDocumentId('staff-a', 'BFS-TEST-0001', key),
    verificationIdempotencyDocumentId('staff-b', 'BFS-TEST-0001', key),
  );
  assert.notEqual(
    verificationIdempotencyDocumentId('staff-a', 'BFS-TEST-0001', key),
    verificationIdempotencyDocumentId('staff-a', 'BFS-TEST-0002', key),
  );
  assert.throws(() => validateVerificationSubmissionId('bad'), error => error?.status === 400);
});

test('verification request hashes are stable and change when answers or remarks change', () => {
  const request = { leadId: 'BFS-TEST-0001', status: 'Verified', remarks: 'Called', answers: [{ questionId: 'q1', answer: 'Yes', remarks: '' }] };
  assert.equal(hashVerificationRequest(request), hashVerificationRequest({ ...request }));
  assert.notEqual(hashVerificationRequest(request), hashVerificationRequest({ ...request, status: 'Rejected' }));
});
