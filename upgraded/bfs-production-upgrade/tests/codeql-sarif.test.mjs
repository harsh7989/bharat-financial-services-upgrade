import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeCodeQLSarif } from '../scripts/codeql-sarif-summary.mjs';

test('high and critical security findings fail the summary gate', () => {
  const summary = summarizeCodeQLSarif({
    runs: [{
      tool: { driver: { rules: [{
        id: 'js/ssrf',
        properties: { tags: ['security', 'external/cwe/cwe-918'], 'security-severity': '8.8' },
      }] } },
      results: [{
        ruleId: 'js/ssrf',
        level: 'error',
        message: { text: 'Untrusted URL reaches a server-side request.' },
        locations: [{ physicalLocation: { artifactLocation: { uri: 'netlify/functions/proxy.mjs' }, region: { startLine: 25 } } }],
      }],
    }],
  });
  assert.equal(summary.findings.length, 1);
  assert.equal(summary.highOrCritical.length, 1);
  assert.equal(summary.highOrCritical[0].line, 25);
});

test('low severity or non-security code quality findings are reported but do not fail', () => {
  const summary = summarizeCodeQLSarif({
    runs: [{
      tool: { driver: { rules: [
        { id: 'js/security-low', properties: { tags: ['security'], 'security-severity': '3.1' } },
        { id: 'js/quality', properties: { tags: ['maintainability'] } },
      ] } },
      results: [
        { ruleId: 'js/security-low', level: 'warning', message: { text: 'Low severity security issue.' } },
        { ruleId: 'js/quality', level: 'warning', message: { text: 'Maintainability issue.' } },
      ],
    }],
  });
  assert.equal(summary.findings.length, 2);
  assert.equal(summary.highOrCritical.length, 0);
});
