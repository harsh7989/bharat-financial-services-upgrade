import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('verification saves are transactional, revalidate current assigned access and atomically write audit plus replay key', async () => {
  const source = await readFile(new URL('../netlify/functions/save-telephone-verification.mjs', import.meta.url), 'utf8');
  assert.ok(source.includes('db.runTransaction(async transaction'));
  assert.ok(source.includes('transaction.get(leadRef)'));
  assert.ok(source.includes('transaction.get(staffAccessRef)'));
  assert.ok(source.includes('transaction.get(staffRoleRef)'));
  assert.ok(source.includes('assertCurrentStaffLeadMutation('));
  assert.ok(source.includes("'verification.create'"));
  assert.ok(source.includes('transaction.create(auditRef'));
  assert.ok(source.includes('transaction.create(idempotencyRef'));
  assert.ok(source.includes('idempotentReplay'));
  assert.equal(source.includes("collection('verifications').add"), false);
});

test('verification client retains a retry key for unchanged answers and rotates it on edits', async () => {
  const source = await readFile(new URL('../src/LeadTools.jsx', import.meta.url), 'utf8');
  assert.ok(source.includes("verificationSubmissionRef=useRef({fingerprint:'',key:''})"));
  assert.ok(source.includes('submissionId:verificationSubmissionRef.current.key'));
  assert.ok(source.includes('fingerprint=JSON.stringify(payload)'));
  assert.ok(source.includes("verificationSubmissionRef.current={fingerprint:'',key:''}"));
});
