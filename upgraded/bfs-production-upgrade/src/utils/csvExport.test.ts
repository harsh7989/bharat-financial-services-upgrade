import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLeadsCsv, escapeCsvCell } from './csvExport';
import { INITIAL_LEADS } from '../data/demoSeed';

test('escapeCsvCell neutralizes spreadsheet formula injection', () => {
  assert.equal(escapeCsvCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(escapeCsvCell('+919876543210'), "'+919876543210");
  assert.equal(escapeCsvCell('-cmd'), "'-cmd");
  assert.equal(escapeCsvCell('@alert'), "'@alert");
});

test('escapeCsvCell quotes commas and embedded quotes per RFC 4180', () => {
  assert.equal(escapeCsvCell('Bareilly, "UP"'), '"Bareilly, ""UP"""');
});

test('buildLeadsCsv includes Agent ID and omits internal notes when flag is false', () => {
  const csv = buildLeadsCsv([INITIAL_LEADS[0]], false);
  assert.ok(csv.includes('Agent ID'));
  assert.ok(csv.includes('BFS-CSC-1042'));
  assert.ok(!csv.includes('Internal Notes'));
  assert.ok(!csv.includes('MaxGain'));

  const adminCsv = buildLeadsCsv([INITIAL_LEADS[0]], true);
  assert.ok(adminCsv.includes('Internal Notes'));
  assert.ok(adminCsv.includes('MaxGain'));
});
