import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('lead subscriptions wait for server-confirmed snapshots', async () => {
  const source = await readFile(new URL('../src/firebase.js', import.meta.url), 'utf8');
  assert.match(source, /onSnapshot\(userLeadsQuery,\s*\{\s*includeMetadataChanges:\s*true\s*\}/);
  assert.match(source, /if\s*\(snapshot\.metadata\.fromCache\)\s*return/);
});

test('assigned staff leads use one programme-scoped owner-or-assignment query', async () => {
  const source = await readFile(new URL('../src/firebase.js', import.meta.url), 'utf8');
  assert.match(source, /\bor,\s*\n\s*serverTimestamp/);
  assert.match(source, /query\(ref, \.\.\.scopeFilters, or\([\s\S]*where\('ownerUid',\s*'==',\s*user\.uid\)[\s\S]*where\('assignedStaffUids',\s*'array-contains',\s*user\.uid\)[\s\S]*\)\)/);
  assert.doesNotMatch(source, /ownerReady|assignedReady|publishAuthorizedLeads/);
});

test('account changes clear the previous employee lead list and hide authorization details', async () => {
  const source = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.match(source, /if\(identityChanged\)\{setLeads\(\[\]\);setSelected\(null\);\}/);
  assert.match(source, /if\(code==='permission-denied'\)\{setLeads\(\[\]\);if\(user\.rawRole==='admin'\)/);
  assert.doesNotMatch(source, /Firestore denied the server query/);
});
