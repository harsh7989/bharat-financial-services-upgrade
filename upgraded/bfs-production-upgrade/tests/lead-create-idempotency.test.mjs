import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hashLeadCreateIdempotencyKey,
  hashLeadCreatePayload,
  validateLeadCreateIdempotencyKey,
} from '../netlify/functions/shared/lead-create-idempotency.mjs';

test('lead-create idempotency keys are validated and scoped to the authenticated UID', () => {
  const key = 'lead-submit-1234567890';
  assert.equal(validateLeadCreateIdempotencyKey(key), key);
  assert.notEqual(hashLeadCreateIdempotencyKey('agent-a', key), hashLeadCreateIdempotencyKey('agent-b', key));
  assert.throws(() => validateLeadCreateIdempotencyKey('bad'), error => error?.status === 400);
  assert.throws(() => validateLeadCreateIdempotencyKey('x'.repeat(81)), error => error?.status === 400);
});

test('lead-create payload hashes are stable and change when customer details change', () => {
  const payload = { name: 'Test Customer', mobile: '9876543210', amount: 100000 };
  assert.equal(hashLeadCreatePayload(payload), hashLeadCreatePayload({ ...payload }));
  assert.notEqual(hashLeadCreatePayload(payload), hashLeadCreatePayload({ ...payload, amount: 200000 }));
});
