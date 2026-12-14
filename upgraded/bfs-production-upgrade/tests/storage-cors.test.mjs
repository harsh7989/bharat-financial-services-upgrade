import assert from 'node:assert/strict';
import test from 'node:test';
import { allowsFilebasePutCors } from '../netlify/functions/shared/storage-cors.mjs';

const policy = {
  CORSRules: [{
    AllowedOrigins: [
      'https://bharatfinance.capital',
      'https://deploy-preview-*--bharatfinservadmin.netlify.app',
    ],
    AllowedMethods: ['GET', 'PUT', 'HEAD'],
    AllowedHeaders: ['*'],
  }],
};

test('active bucket CORS allows the BFS Deploy Preview origin for signed PUT uploads', () => {
  assert.equal(
    allowsFilebasePutCors(policy, 'https://deploy-preview-19--bharatfinservadmin.netlify.app'),
    true,
  );
  assert.equal(
    allowsFilebasePutCors(policy, 'https://deploy-preview-123--bharatfinservadmin.netlify.app'),
    true,
  );
  assert.equal(allowsFilebasePutCors(policy, 'https://bharatfinance.capital'), true);
});

test('bucket CORS rejects other origins, lookalike hosts and non-HTTPS preview URLs', () => {
  assert.equal(allowsFilebasePutCors(policy, 'http://deploy-preview-19--bharatfinservadmin.netlify.app'), false);
  assert.equal(allowsFilebasePutCors(policy, 'https://deploy-preview-19--another-site.netlify.app'), false);
  assert.equal(allowsFilebasePutCors(policy, 'https://deploy-preview-19--bharatfinservadmin.netlify.app.evil.test'), false);
  assert.equal(allowsFilebasePutCors(policy, 'https://bharatfinservadmin.netlify.app.evil.test'), false);
});

test('bucket CORS requires PUT and the Content-Type request header', () => {
  assert.equal(allowsFilebasePutCors({ CORSRules: [{ ...policy.CORSRules[0], AllowedMethods: ['GET'] }] },
    'https://deploy-preview-19--bharatfinservadmin.netlify.app'), false);
  assert.equal(allowsFilebasePutCors({ CORSRules: [{ ...policy.CORSRules[0], AllowedHeaders: ['x-amz-*'] }] },
    'https://deploy-preview-19--bharatfinservadmin.netlify.app'), false);
  assert.equal(allowsFilebasePutCors({ CORSRules: [] },
    'https://deploy-preview-19--bharatfinservadmin.netlify.app'), false);
});
