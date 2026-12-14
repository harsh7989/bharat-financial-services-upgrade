import test from 'node:test';
import assert from 'node:assert/strict';
import {
  legacyLeadImportExitCode,
  recordLegacyLeadWriteFailure,
} from '../scripts/legacy-lead-import-status.mjs';
import {
  isCanonicalAgentType,
  needsAgentTypeBackfill,
  normalizeAgentType,
  prepareLegacyLeadForImport,
} from '../netlify/functions/shared/agent-types.mjs';

test('legacy import removes private internal notes from the readable lead payload', () => {
  const result = prepareLegacyLeadForImport({
    id: 'BFS-LEGACY-101',
    name: 'Test customer',
    internal: 'Sensitive internal follow-up note',
  });

  assert.equal(result.lead.id, 'BFS-LEGACY-101');
  assert.equal(Object.hasOwn(result.lead, 'internal'), false);
  assert.equal(result.internalNote, 'Sensitive internal follow-up note');
  assert.equal(result.lead.agentType, 'csc');
});

test('legacy import keeps an explicit Sales programme and still separates notes', () => {
  const result = prepareLegacyLeadForImport({
    id: 'BFS-LEGACY-102',
    agentType: 'sales',
    internal: 'Internal review note',
  });

  assert.equal(result.lead.agentType, 'sales');
  assert.equal(Object.hasOwn(result.lead, 'internal'), false);
  assert.equal(result.internalNote, 'Internal review note');
});

test('legacy import infers Sales from the legacy agent discriminator', () => {
  for (const legacyAgent of ['Sales', 'sales', ' SALES ']) {
    const result = prepareLegacyLeadForImport({
      id: 'BFS-LEGACY-103',
      agent: legacyAgent,
      internal: 'Internal sales note',
    });
    assert.equal(result.lead.agentType, 'sales');
    assert.equal(Object.hasOwn(result.lead, 'internal'), false);
    assert.equal(result.internalNote, 'Internal sales note');
  }
});

test('explicit canonical CSC takes precedence over a legacy Sales label', () => {
  const result = prepareLegacyLeadForImport({ agentType: 'csc', agent: 'Sales' });
  assert.equal(result.lead.agentType, 'csc');
});

test('legacy import normalizes missing, null and unrecognized programmes to CSC', () => {
  for (const value of [undefined, null, '', 'unknown', 'CSC']) {
    const result = prepareLegacyLeadForImport({ agentType: value });
    assert.equal(result.lead.agentType, 'csc');
    assert.equal(isCanonicalAgentType(result.lead.agentType), true);
  }
});

test('programme backfill is required only for missing or unrecognized values', () => {
  for (const value of [undefined, null, '', 'unknown', 'CSC']) {
    assert.equal(needsAgentTypeBackfill({ agentType: value }), true);
    assert.equal(normalizeAgentType(value), 'csc');
  }

  assert.equal(needsAgentTypeBackfill({ agentType: 'csc' }), false);
  assert.equal(needsAgentTypeBackfill({ agentType: 'sales' }), false);
});

test('legacy lead write failures are counted separately from skipped records', () => {
  const counts = { skippedNoUid: 3, failedWrites: 0 };

  assert.equal(legacyLeadImportExitCode(counts), 0);
  recordLegacyLeadWriteFailure(counts);

  assert.equal(counts.failedWrites, 1);
  assert.equal(counts.skippedNoUid, 3);
  assert.equal(legacyLeadImportExitCode(counts), 1);
});

test('legacy importer exits successfully when there are no lead write failures', () => {
  assert.equal(legacyLeadImportExitCode({ failedWrites: 0 }), 0);
});
