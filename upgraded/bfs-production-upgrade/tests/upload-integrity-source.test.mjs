import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('upload URLs point to staging keys and confirmed metadata points to a permanent copy', async () => {
  const create = await readFile(new URL('../netlify/functions/create-upload-url.mjs', import.meta.url), 'utf8');
  const confirm = await readFile(new URL('../netlify/functions/confirm-upload.mjs', import.meta.url), 'utf8');
  assert.match(create, /buildStagingObjectKey\(fileId\)/);
  assert.match(create, /stagingCleanupComplete:\s*false/);
  assert.match(confirm, /promoteObject\(stagingKey,\s*permanentKey/);
  assert.match(confirm, /objectKey:\s*permanentKey/);
  assert.match(confirm, /stagingObjectKey:\s*stagingKey/);
  assert.match(confirm, /fresh\.objectKey !== stagingKey/);
  assert.match(confirm, /stagingCleanupComplete/);
  assert.doesNotMatch(create, /private\/(?:leads|applications)\//);
});

test('upload confirmation rechecks current assignment and employee session during commit', async () => {
  const confirm = await readFile(new URL('../netlify/functions/confirm-upload.mjs', import.meta.url), 'utf8');
  assert.match(confirm, /tx\.get\(staffAccessRef\)/);
  assert.match(confirm, /tx\.get\(staffRoleRef\)/);
  assert.match(confirm, /staffAuthTimeIsFresh/);
  assert.match(confirm, /assertStaffLeadAccess\(currentStaff,\s*targetData,\s*'files\.upload'\)/);
  assert.match(confirm, /assertApplicantUploadStatusAllowed\(targetData\.status\)/);
});

test('staff do not receive generated PDF metadata from the lead-file listing route', async () => {
  const source = await readFile(new URL('../netlify/functions/list-lead-files.mjs', import.meta.url), 'utf8');
  assert.match(source, /user\.role === 'admin'[\s\S]*generatedFiles/);
  assert.match(source, /Promise\.resolve\(\{ docs: \[\] \}\)/);
});
