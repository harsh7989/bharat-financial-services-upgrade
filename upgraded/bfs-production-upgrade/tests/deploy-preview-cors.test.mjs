import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { originAllowed } from '../netlify/functions/shared/http.mjs';

test('server accepts only HTTPS Netlify Deploy Preview origins for the BFS site', () => {
  const previous = process.env.APP_ORIGINS;
  process.env.APP_ORIGINS = [
    'https://bharatfinance.capital',
    'https://www.bharatfinance.capital',
    'https://bharatfinservadmin.netlify.app',
  ].join(',');

  try {
    const allowed = origin => originAllowed(new Request('https://api.example.test', {
      headers: { origin },
    }));

    assert.equal(allowed('https://bharatfinance.capital'), true);
    assert.equal(allowed('https://deploy-preview-19--bharatfinservadmin.netlify.app'), true);
    assert.equal(allowed('https://deploy-preview-123--bharatfinservadmin.netlify.app'), true);
    assert.equal(allowed('http://deploy-preview-19--bharatfinservadmin.netlify.app'), false);
    assert.equal(allowed('https://deploy-preview-test--bharatfinservadmin.netlify.app'), false);
    assert.equal(allowed('https://deploy-preview-19--another-site.netlify.app'), false);
    assert.equal(allowed('https://deploy-preview-19--bharatfinservadmin.netlify.app.evil.test'), false);
  } finally {
    if (previous === undefined) delete process.env.APP_ORIGINS;
    else process.env.APP_ORIGINS = previous;
  }
});

test('Filebase CORS permits browser PUTs from the BFS Deploy Preview host pattern without a public wildcard', async () => {
  const config = JSON.parse(await readFile(new URL('../docs/r2-cors.json', import.meta.url), 'utf8'));
  const rule = config.CORSRules.find(item => item.AllowedMethods?.includes('PUT'));

  assert.ok(rule, 'a CORS rule must allow PUT uploads');
  assert.ok(rule.AllowedHeaders.includes('*'), 'signed uploads must be able to request their required headers');
  assert.ok(rule.AllowedOrigins.includes('https://bharatfinance.capital'));
  assert.ok(rule.AllowedOrigins.includes('https://www.bharatfinance.capital'));
  assert.ok(rule.AllowedOrigins.includes('https://bharatfinservadmin.netlify.app'));
  assert.ok(rule.AllowedOrigins.includes('https://deploy-preview-*--bharatfinservadmin.netlify.app'));
  assert.equal(rule.AllowedOrigins.includes('*'), false, 'the policy must not allow every website origin');
});
