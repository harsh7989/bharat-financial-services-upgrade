import test from 'node:test';
import assert from 'node:assert/strict';
import {
  needsLegacyAgentTypeNormalization,
  normalizeLegacyAgentType,
  prepareLegacyLeadRecord,
} from '../scripts/legacy-lead-record.mjs';

test('legacy importer removes private internal notes from the readable lead record', () => {
  const old = {
    id: 'BFS-LEGACY-0001',
    username: 'old-agent',
    ownerUid: 'untrusted-old-owner',
    assignedStaffUids: ['stale-staff-uid'],
    internal: 'Private underwriting note',
    amount: '150000',
    income: '45000',
  };
  const { lead, internalNote } = prepareLegacyLeadRecord(old, 'verified-agent-uid', new Date(0));

  assert.equal(Object.hasOwn(lead, 'internal'), false);
  assert.equal(Object.hasOwn(lead, 'assignedStaffUids'), false);
  assert.equal(internalNote, 'Private underwriting note');
  assert.equal(lead.ownerUid, 'verified-agent-uid');
  assert.equal(lead.agentType, 'csc');
  assert.equal(lead.amount, 150000);
  assert.equal(lead.income, 45000);
  assert.equal(old.internal, 'Private underwriting note', 'the legacy source object is not mutated');
});

test('legacy importer preserves only the explicit Sales programme and defaults other values to CSC', () => {
  assert.equal(normalizeLegacyAgentType('sales'), 'sales');
  assert.equal(normalizeLegacyAgentType('csc'), 'csc');
  assert.equal(normalizeLegacyAgentType(undefined), 'csc');
  assert.equal(normalizeLegacyAgentType(null), 'csc');
  assert.equal(normalizeLegacyAgentType('unknown'), 'csc');
  assert.equal(needsLegacyAgentTypeNormalization('sales'), false);
  assert.equal(needsLegacyAgentTypeNormalization('csc'), false);
  assert.equal(needsLegacyAgentTypeNormalization(undefined), true);
  assert.equal(needsLegacyAgentTypeNormalization(null), true);
  assert.equal(needsLegacyAgentTypeNormalization('unknown'), true);
});

test('legacy importer keeps private notes separate and emits explicit Sales scope', () => {
  const { lead, internalNote } = prepareLegacyLeadRecord({
    id: 'BFS-LEGACY-0002',
    username: 'sales-agent',
    agentType: 'sales',
    internal: 'Internal review note',
    date: '1760000000000',
  }, 'sales-agent-uid', new Date(0));

  assert.equal(lead.agentType, 'sales');
  assert.equal(internalNote, 'Internal review note');
  assert.equal(lead.createdAt.getTime(), 1760000000000);
  assert.equal(Object.hasOwn(lead, 'internal'), false);
});

test('legacy importer does not create an admin note for empty or non-string internal values', () => {
  for (const internal of ['', '   ', null, { secret: 'not a note string' }]) {
    const { lead, internalNote } = prepareLegacyLeadRecord({
      id: 'BFS-LEGACY-0003',
      username: 'old-agent',
      internal,
    }, 'agent-uid', new Date(0));

    assert.equal(internalNote, '');
    assert.equal(Object.hasOwn(lead, 'internal'), false);
  }
});


test('legacy importer never carries forward stale staff assignment grants', () => {
  const { lead } = prepareLegacyLeadRecord({
    id: 'BFS-LEGACY-0004',
    username: 'old-agent',
    assignedStaffUids: ['former-employee', 'unknown-user'],
    assignedStaffUid: 'another-stale-user',
  }, 'verified-agent-uid', new Date(0));

  assert.equal(Object.hasOwn(lead, 'assignedStaffUids'), false);
  assert.equal(Object.hasOwn(lead, 'assignedStaffUid'), false);
});
