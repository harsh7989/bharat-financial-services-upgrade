import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('lead subscriptions wait for server-confirmed snapshots', async () => {
  const source = await readFile(new URL('../src/firebase.js', import.meta.url), 'utf8');
  assert.match(source, /onSnapshot\(userLeadsQuery,\s*\{\s*includeMetadataChanges:\s*true\s*\}/);
  assert.match(source, /if\s*\(snapshot\.metadata\.fromCache\)\s*return/);
});

test('staff lead lists use the authenticated server endpoint instead of client Firestore queries', async () => {
  const source = await readFile(new URL('../src/firebase.js', import.meta.url), 'utf8');
  assert.match(source, /apiRequest\('list-workspace-leads'\)/);
  assert.match(source, /if \(!user\.permissions\?\.includes\('leads\.read_all'\) && !user\.permissions\?\.includes\('leads\.read_assigned'\)\)\s*\{\s*return \(\) => \{\};/);
  assert.match(source, /setInterval\(refresh,\s*15000\)/);
  assert.match(source, /error\.status === 401 \|\| error\.status === 403/);
  assert.match(source, /refreshTimer\) clearInterval\(refreshTimer\)/);
  assert.doesNotMatch(source, /\bor\s*\(/);
});

test('revoked lead access closes the selected drawer after a confirmed list refresh', async () => {
  const source = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.match(source, /if\(!leadsReady\|\|!selected\?\.id\)return/);
  assert.match(source, /if\(!leads\.some\(lead=>lead\.id===selected\.id\)\)\{\s*setSelected\(null\)/);
  assert.match(source, /setLeadsReady\(true\)/);
});

test('account changes clear the previous employee lead list and hide Firestore authorization details', async () => {
  const source = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.match(source, /if\(identityChanged\)\{setLeads\(\[\]\);setSelected\(null\);setLeadsReady\(false\);\}/);
  assert.doesNotMatch(source, /Firestore denied the server query/);
  assert.match(source, /if\(user\.rawRole==='staff'\)setLeads\(\[\]\)/);
});

test('lead creation atomically commits idempotency record, lead, notification and audit entry', async () => {
  const source = await readFile(new URL('../netlify/functions/create-lead.mjs', import.meta.url), 'utf8');
  assert.match(source, /validateLeadCreateIdempotencyKey\(body\.idempotencyKey\)/);
  assert.match(source, /db\.runTransaction\(async tx/);
  assert.match(source, /tx\.create\(leadRef, data\)/);
  assert.match(source, /tx\.create\(notificationRef/);
  assert.match(source, /tx\.create\(auditRef/);
  assert.match(source, /tx\.create\(idempotencyRef/);
  assert.match(source, /existing\.requestHash !== requestHash/);
  assert.doesNotMatch(source, /await db\.collection\('notifications'\)\.add/);
  assert.doesNotMatch(source, /await audit\(user, 'lead\.created'/);
});

test('lead submit uses one retry key per unchanged form and validates real Indian mobile digits', async () => {
  const source = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.match(source, /leadCreateRequestRef=useRef\(\{fingerprint:'',key:''\}\)/);
  assert.match(source, /fingerprint=JSON\.stringify\(payload\)/);
  assert.match(source, /idempotencyKey:leadCreateRequestRef\.current\.key/);
  assert.match(source, /\^\[6-9\]\\d\{9\}\$/);
});
