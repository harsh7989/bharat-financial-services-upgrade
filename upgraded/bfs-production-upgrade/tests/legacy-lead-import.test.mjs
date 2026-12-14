import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertLegacyImportBackupMatchesSource,
  buildLegacyLeadImportPlan,
  createLegacyImportPlanSha256,
  validateLegacyImportAuthUsers,
} from '../scripts/legacy-lead-import.mjs';

const mapping = {
  'csc-agent': { uid: 'verified-csc-uid', email: 'csc@example.test' },
  'sales-agent': { uid: 'verified-sales-uid', email: 'sales@example.test' },
};
const sourceItems = [
  { id: 'BFS-LEGACY-0001', username: 'csc-agent', amount: '150000', internal: 'Private note' },
  { id: 'BFS-LEGACY-0002', username: 'sales-agent', agentType: 'sales', amount: '200000' },
  { id: 'BFS-LEGACY-0003', username: 'old-agent', amount: '100000' },
  { id: 'BFS-LEGACY-0004', username: 'csc-agent', demo: true },
  { id: 'bad id', username: 'csc-agent' },
];

test('dry-run plan identifies eligible and skipped records without writing', () => {
  const plan = buildLegacyLeadImportPlan(sourceItems, mapping, new Set(['BFS-LEGACY-0002']), new Date(0));
  assert.equal(plan.records.length, 1);
  assert.equal(plan.records[0].uid, 'verified-csc-uid');
  assert.equal(plan.records[0].lead.agentType, 'csc');
  assert.equal(plan.records[0].internalNote, 'Private note');
  assert.equal(plan.counts.skippedDemo, 1);
  assert.equal(plan.counts.skippedNoUid, 1);
  assert.equal(plan.counts.skippedInvalidId, 1);
  assert.equal(plan.counts.skippedExisting, 1);
});

test('mapping values must include an approved UID and expected Auth email', () => {
  assert.throws(() => buildLegacyLeadImportPlan([sourceItems[0]], { 'csc-agent': 'wrong-uid' }), /uid and email/);
  assert.throws(() => buildLegacyLeadImportPlan([sourceItems[0]], {
    'csc-agent': { uid: 'x', email: 'not-an-email' },
  }), /expected Firebase Auth email/);
  assert.throws(() => buildLegacyLeadImportPlan([sourceItems[0]], {
    'csc-agent': { uid: 'valid-uid', email: 'csc@example.test', command: 'anything' },
  }), /only uid and email/);
});

test('duplicate legacy lead IDs fail before an import plan is returned', () => {
  assert.throws(() => buildLegacyLeadImportPlan([sourceItems[0], sourceItems[0]], mapping), /duplicate lead IDs/);
});

test('mapped Firebase Auth accounts must exist, be enabled and match the expected email', () => {
  const plan = buildLegacyLeadImportPlan([sourceItems[0]], mapping);
  assert.equal(validateLegacyImportAuthUsers(plan, new Map([
    ['verified-csc-uid', { email: 'csc@example.test', disabled: false }],
  ])), true);
  assert.throws(() => validateLegacyImportAuthUsers(plan, new Map()), /missing or disabled/);
  assert.throws(() => validateLegacyImportAuthUsers(plan, new Map([
    ['verified-csc-uid', { email: 'someone-else@example.test', disabled: false }],
  ])), /does not match/);
  assert.throws(() => validateLegacyImportAuthUsers(plan, new Map([
    ['verified-csc-uid', { email: 'csc@example.test', disabled: true }],
  ])), /missing or disabled/);
});

test('pre-import backup must match the current source document and Firebase project', () => {
  const source = { items: [{ id: 'BFS-LEGACY-0001', value: 1 }] };
  const backup = {
    projectId: 'bharat-financial-services',
    collections: { bfs_demo: [{ id: 'leads', data: { items: source.items } }] },
  };
  assert.equal(assertLegacyImportBackupMatchesSource(backup, source, 'bharat-financial-services'), true);
  assert.throws(() => assertLegacyImportBackupMatchesSource(backup, source, 'other-project'), /different Firebase project/);
  assert.throws(() => assertLegacyImportBackupMatchesSource({
    projectId: 'bharat-financial-services', collections: {},
  }, source, 'bharat-financial-services'), /does not contain/);
  assert.throws(() => assertLegacyImportBackupMatchesSource(backup, {
    items: [{ id: 'BFS-LEGACY-0001', value: 2 }],
  }, 'bharat-financial-services'), /changed after the pre-import backup/);
});

test('plan digest changes when owner mapping or private note changes', () => {
  const first = buildLegacyLeadImportPlan([sourceItems[0]], mapping);
  const digest = createLegacyImportPlanSha256(first);
  const otherOwner = buildLegacyLeadImportPlan([sourceItems[0]], {
    'csc-agent': { uid: 'another-uid', email: 'csc@example.test' },
  });
  const otherNote = buildLegacyLeadImportPlan([{ ...sourceItems[0], internal: 'A changed private note' }], mapping);
  assert.notEqual(createLegacyImportPlanSha256(otherOwner), digest);
  assert.notEqual(createLegacyImportPlanSha256(otherNote), digest);
});
