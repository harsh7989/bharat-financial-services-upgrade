import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('lead subscriptions do not publish local-cache snapshots before server authorization', async () => {
  const source = await readFile(new URL('../src/firebase.js', import.meta.url), 'utf8');
  assert.match(source, /onSnapshot\(q,\s*\{\s*includeMetadataChanges:\s*true\s*\}/);
  assert.match(source, /if\s*\(snapshot\.metadata\.fromCache\)\s*return/);
});

test('account changes clear the previous employee lead list before loading the next identity', async () => {
  const source = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.match(source, /if\(identityChanged\)\{setLeads\(\[\]\);setSelected\(null\);\}/);
  assert.match(source, /Could not load leads \(\$\{code\}\)/);
});
