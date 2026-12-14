import test from 'node:test';
import assert from 'node:assert/strict';
import { nextStaffValidAfter, staffAuthTimeIsFresh } from '../netlify/functions/shared/staff-session.mjs';

test('staff activation cutoff advances to the next Firebase auth_time second', () => {
  assert.equal(nextStaffValidAfter(1_000), 2);
  assert.equal(nextStaffValidAfter(1_999), 2);
  assert.equal(nextStaffValidAfter(2_000), 3);
});

test('a token issued before the staff activation cutoff is rejected', () => {
  const validAfter = nextStaffValidAfter(1_999);
  assert.equal(validAfter, 2);
  assert.equal(staffAuthTimeIsFresh(1, validAfter), false);
  assert.equal(staffAuthTimeIsFresh(1.999, validAfter), false);
});

test('a fresh sign-in at or after the cutoff is accepted consistently', () => {
  const validAfter = nextStaffValidAfter(1_999);
  assert.equal(staffAuthTimeIsFresh(2, validAfter), true);
  assert.equal(staffAuthTimeIsFresh(3, validAfter), true);
});

test('invalid auth times and cutoffs fail closed', () => {
  for (const [authTime, validAfter] of [
    [null, 2], [undefined, 2], ['invalid', 2], [2, null], [2, undefined], [2, 'invalid'],
  ]) {
    assert.equal(staffAuthTimeIsFresh(authTime, validAfter), false);
  }
  assert.throws(() => nextStaffValidAfter(Number.NaN), TypeError);
});
