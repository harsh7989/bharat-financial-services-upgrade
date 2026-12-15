import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('lead subscriptions wait for server-confirmed snapshots', async () => {
  const source = await readFile(new URL('../src/firebase.js', import.meta.url), 'utf8');
  assert.match(source, /onSnapshot\(userLeadsQuery,\s*\{\s*includeMetadataChanges:\s*true\s*\}/);
  assert.match(source, /if\s*\(snapshot\.metadata\.fromCache\)\s*return/);
});

test('assigned staff leads use separate owner and assignment queries instead of a compound OR', async () => {
  const source = await readFile(new URL('../src/firebase.js', import.meta.url), 'utf8');
  assert.match(source, /where\('ownerUid',\s*'==',\s*user\.uid\)/);
  assert.match(source, /where\('assignedStaffUids',\s*'array-contains',\s*user\.uid\)/);
  assert.doesNotMatch(source, /\bor\s*\(/);
  assert.match(source, /error\?\.code === 'permission-denied'/);
  assert.match(source, /setDocs\(\[\]\);\s*setReady\(true\);\s*publishAuthorizedLeads\(\)/);
});

test('account changes clear the previous employee lead list and hide authorization details', async () => {
  const source = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.match(source, /if\(identityChanged\)\{setLeads\(\[\]\);setSelected\(null\);\}/);
  assert.match(source, /if\(code==='permission-denied'\)\{setLeads\(\[\]\);if\(user\.rawRole==='admin'\)/);
  assert.doesNotMatch(source, /Firestore denied the server query/);
});
