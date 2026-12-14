import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FIREBASE_OPS_ACTIONS,
  validateFirebaseOpsRequest,
} from '../scripts/validate-firebase-ops-request.mjs';

test('Firebase operations allow only the three reviewed admin actions', () => {
  assert.deepEqual(FIREBASE_OPS_ACTIONS, [
    'migrate-notes-dry-run',
    'backup-export',
    'backup-and-migrate-notes',
    'legacy-leads-dry-run',
    'backup-and-import-legacy-leads',
  ]);
});

test('read-only dry-run request is accepted without confirmation', () => {
  assert.deepEqual(
    validateFirebaseOpsRequest({ action: 'migrate-notes-dry-run' }),
    { action: 'migrate-notes-dry-run', confirm: '' },
  );
});

test('backup export request is accepted and has no destructive confirmation', () => {
  assert.deepEqual(
    validateFirebaseOpsRequest({ action: 'backup-export' }),
    { action: 'backup-export', confirm: '' },
  );
});

test('legacy importer dry-run is accepted without confirmation', () => {
  assert.deepEqual(
    validateFirebaseOpsRequest({ action: 'legacy-leads-dry-run' }),
    { action: 'legacy-leads-dry-run', confirm: '' },
  );
});

test('legacy importer apply requires the exact APPLY confirmation', () => {
  assert.deepEqual(
    validateFirebaseOpsRequest({ action: 'backup-and-import-legacy-leads', confirm: 'APPLY' }),
    { action: 'backup-and-import-legacy-leads', confirm: 'APPLY' },
  );
  assert.throws(
    () => validateFirebaseOpsRequest({ action: 'backup-and-import-legacy-leads' }),
    /exact APPLY confirmation/,
  );
});

test('migration apply request requires the exact APPLY confirmation', () => {
  assert.deepEqual(
    validateFirebaseOpsRequest({ action: 'backup-and-migrate-notes', confirm: 'APPLY' }),
    { action: 'backup-and-migrate-notes', confirm: 'APPLY' },
  );
  for (const confirm of ['', 'apply', 'YES', 'APPLY ']) {
    assert.throws(
      () => validateFirebaseOpsRequest({ action: 'backup-and-migrate-notes', confirm }),
      /exact APPLY confirmation/,
    );
  }
});

test('unknown commands and arbitrary shell fields are rejected', () => {
  assert.throws(
    () => validateFirebaseOpsRequest({ action: 'deploy-arbitrary-command' }),
    /approved allowlist/,
  );
  assert.throws(
    () => validateFirebaseOpsRequest({ action: 'backup-export', command: 'rm -rf /' }),
    /Unsupported.*field/,
  );
});

test('malformed input and wrong confirmation types fail closed', () => {
  for (const value of [null, [], 'backup-export', 42]) {
    assert.throws(() => validateFirebaseOpsRequest(value));
  }
  assert.throws(
    () => validateFirebaseOpsRequest({ action: 'backup-export', confirm: true }),
    /confirmation must be a string/,
  );
  assert.throws(
    () => validateFirebaseOpsRequest({ action: 'backup-export', confirm: 'APPLY' }),
    /not accepted/,
  );
});
