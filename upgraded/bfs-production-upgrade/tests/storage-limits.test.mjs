import test from 'node:test';
import assert from 'node:assert/strict';
import { SAFE_FREE_STORAGE_BYTES } from '../netlify/functions/shared/storage-limits.mjs';

test('Filebase application storage budget stays below its documented 5 GB free capacity', () => {
  assert.equal(SAFE_FREE_STORAGE_BYTES, 4_000_000_000);
  assert.ok(SAFE_FREE_STORAGE_BYTES < 5_000_000_000);
});
