import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('lead read rules safely handle records created before owner and assignment metadata existed', async () => {
  const rules = await readFile(new URL('../firestore.rules', import.meta.url), 'utf8');
  assert.match(rules, /resource\.data\.get\('ownerUid',\s*''\)/);
  assert.match(rules, /resource\.data\.get\('assignedStaffUids',\s*\[\]\)/);
});

test('agent data reads are denied while either user or agent profile is suspended or pending', async () => {
  const rules = await readFile(new URL('../firestore.rules', import.meta.url), 'utf8');
  assert.match(rules, /function agentProfilePath\(\)/);
  assert.match(rules, /function userProfilePath\(\)/);
  assert.match(rules, /function agentIsNotSuspended\(\)/);
  assert.match(rules, /role\(\) == 'agent' && agentIsNotSuspended\(\)/);
  assert.match(rules, /recipientUid == request\.auth\.uid && \(role\(\) != 'agent' \|\| agentIsNotSuspended\(\)\)/);
});
