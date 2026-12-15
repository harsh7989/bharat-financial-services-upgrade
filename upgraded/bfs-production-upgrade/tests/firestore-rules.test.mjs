import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('lead read rules safely handle records created before owner and assignment metadata existed', async () => {
  const rules = await readFile(new URL('../firestore.rules', import.meta.url), 'utf8');
  assert.match(rules, /resource\.data\.get\('ownerUid',\s*''\)/);
  assert.match(rules, /resource\.data\.get\('assignedStaffUids',\s*\[\]\)/);
});
