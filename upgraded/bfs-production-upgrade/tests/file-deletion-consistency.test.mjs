import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('file deletion is retryable and updates object, metadata, storage accounting and audit safely', async () => {
  const source = await readFile(new URL('../netlify/functions/delete-lead-file.mjs', import.meta.url), 'utf8');
  assert.match(source, /deletionStatus: 'deleting'/);
  assert.match(source, /assertCurrentActor\(user, targetType, parentSnapshot\.data\(\), accessSnapshot, roleSnapshot, ownerSnapshot, kind\)/);
  assert.match(source, /await deleteObject\(claim\.objectKey\)/);
  assert.match(source, /tx\.delete\(fileRef\)/);
  assert.match(source, /usedBytes: Math\.max\(0, Number\(usage\.usedBytes \|\| 0\) - size\)/);
  assert.match(source, /tx\.create\(auditRef/);
  assert.doesNotMatch(source, /reduceUsedStorage\(|await audit\(user/);
});

test('files marked deleting are hidden from lists and cannot receive new signed download URLs', async () => {
  const download = await readFile(new URL('../netlify/functions/create-download-url.mjs', import.meta.url), 'utf8');
  const leadList = await readFile(new URL('../netlify/functions/list-lead-files.mjs', import.meta.url), 'utf8');
  const appList = await readFile(new URL('../netlify/functions/list-application-files.mjs', import.meta.url), 'utf8');
  assert.match(download, /file\.deletionStatus === 'deleting'/);
  assert.match(leadList, /deletionStatus !== 'deleting'/);
  assert.match(appList, /deletionStatus!=='deleting'/);
});
