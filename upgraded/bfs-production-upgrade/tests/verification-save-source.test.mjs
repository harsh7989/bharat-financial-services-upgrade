import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('verification saves are transactional, revalidate current assigned access and atomically write audit plus replay key', async () => {
  const source = await readFile(new URL('../netlify/functions/save-telephone-verification.mjs', import.meta.url), 'utf8');
  assert.match(source, /db\.runTransaction\(async transaction/);
  assert.match(source, /transaction\.get\(leadRef\)/);
  assert.match(source, /transaction\.get\(staffAccessRef\)/);
  assert.match(source, /transaction\.get\(staffRoleRef\)/);
  assert.match(source, /assertCurrentStaffLeadMutation\([\s\S]*'verification\.create'\)/);
  assert.match(source, /transaction\.create\(auditRef/);
  assert.match(source, /transaction\.create\(idempotencyRef/);
  assert.match(source, /idempotencyReplay/);
  assert.doesNotMatch(source, /collection\('verifications'\)\.add/);
});

test('verification client retains a retry key for unchanged answers and rotates it on edits', async () => {
  const source = await readFile(new URL('../src/LeadTools.jsx', import.meta.url), 'utf8');
  assert.match(source, /verificationSubmissionRef=useRef\(\{fingerprint:'',key:''\}\)/);
  assert.match(source, /submissionId:verificationSubmissionRef\.current\.key/);
  assert.match(source, /fingerprint=JSON\.stringify\(payload\)/);
  assert.match(source, /verificationSubmissionRef\.current=\{fingerprint:'',key:''\}/);
});
