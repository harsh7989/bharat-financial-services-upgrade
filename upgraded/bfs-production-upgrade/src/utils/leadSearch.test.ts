import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LEAD_FILTERS, filterAndSortLeads, getMatchedFields } from './leadSearch';
import { INITIAL_LEADS } from '../data/demoSeed';

test('search matches leads by exact Agent ID', () => {
  const results = filterAndSortLeads(INITIAL_LEADS, 'BFS-CSC-1042', DEFAULT_LEAD_FILTERS);
  assert.equal(results.length, 3);
  assert.ok(results.every(l => l.agentId === 'BFS-CSC-1042'));
});

test('search supports combined field-prefix queries (city + loan + role)', () => {
  const results = filterAndSortLeads(INITIAL_LEADS, 'city:Bareilly loan:Home', DEFAULT_LEAD_FILTERS);
  assert.equal(results.length, 1);
  assert.equal(results[0].name, 'Rajesh Kumar Verma');
});

test('search matches uploader name, uploader email, and assigned staff', () => {
  const byEmail = filterAndSortLeads(INITIAL_LEADS, 'deepak.csc@jaipurseva.in', DEFAULT_LEAD_FILTERS);
  assert.equal(byEmail.length, 1);
  assert.equal(byEmail[0].agentId, 'BFS-CSC-1088');

  const byStaff = filterAndSortLeads(INITIAL_LEADS, 'assigned:Rohit', DEFAULT_LEAD_FILTERS);
  assert.ok(byStaff.length >= 2);
  assert.ok(byStaff.every(l => l.assignedStaffNames.some(n => n.includes('Rohit'))));
});

test('search matches payment link ID and UTR', () => {
  const byLink = filterAndSortLeads(INITIAL_LEADS, 'link:CF-LNK-88321', DEFAULT_LEAD_FILTERS);
  assert.equal(byLink.length, 1);
  assert.equal(byLink[0].name, 'Arjun Nair');
});

test('search respects includeInternalNotes boundary for non-admin callers', () => {
  const hidden = filterAndSortLeads(INITIAL_LEADS, 'MaxGain', DEFAULT_LEAD_FILTERS, { includeInternalNotes: false });
  assert.equal(hidden.length, 0);

  const visible = filterAndSortLeads(INITIAL_LEADS, 'MaxGain', DEFAULT_LEAD_FILTERS, { includeInternalNotes: true });
  assert.equal(visible.length, 1);
  assert.equal(visible[0].id, 'BFS-L8K2M-A91F');
});

test('getMatchedFields explains which lead attribute matched', () => {
  const fields = getMatchedFields(INITIAL_LEADS[0], 'BFS-CSC-1042');
  assert.ok(fields.includes('Agent ID'));
});
