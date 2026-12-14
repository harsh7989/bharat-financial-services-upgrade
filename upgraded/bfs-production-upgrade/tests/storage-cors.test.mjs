import assert from 'node:assert/strict';
import test from 'node:test';
import {
  allowsFilebasePutCors,
  validateFilebasePutPreflight,
} from '../netlify/functions/shared/storage-cors.mjs';

const policy = {
  CORSRules: [{
    AllowedOrigins: [
      'https://bharatfinance.capital',
      'https://deploy-preview-19--bharatfinservadmin.netlify.app',
      'https://deploy-preview-21--bharatfinservadmin.netlify.app',
    ],
    AllowedMethods: ['GET', 'PUT', 'HEAD'],
    AllowedHeaders: ['*'],
  }],
};

test('active bucket CORS allows the exact BFS preview origins for signed PUT uploads', () => {
  assert.equal(allowsFilebasePutCors(policy, 'https://deploy-preview-19--bharatfinservadmin.netlify.app'), true);
  assert.equal(allowsFilebasePutCors(policy, 'https://deploy-preview-21--bharatfinservadmin.netlify.app'), true);
  assert.equal(allowsFilebasePutCors(policy, 'https://bharatfinance.capital'), true);
});

test('Filebase CORS matching rejects undocumented partial hostname wildcards and other sites', () => {
  const wildcardPolicy = {
    CORSRules: [{
      ...policy.CORSRules[0],
      AllowedOrigins: ['https://deploy-preview-*--bharatfinservadmin.netlify.app'],
    }],
  };
  assert.equal(allowsFilebasePutCors(wildcardPolicy, 'https://deploy-preview-21--bharatfinservadmin.netlify.app'), false);
  assert.equal(allowsFilebasePutCors(policy, 'https://deploy-preview-22--bharatfinservadmin.netlify.app'), false);
  assert.equal(allowsFilebasePutCors(policy, 'http://deploy-preview-21--bharatfinservadmin.netlify.app'), false);
  assert.equal(allowsFilebasePutCors(policy, 'https://deploy-preview-21--another-site.netlify.app'), false);
  assert.equal(allowsFilebasePutCors(policy, 'https://deploy-preview-21--bharatfinservadmin.netlify.app.evil.test'), false);
});

test('bucket CORS requires PUT and the Content-Type request header', () => {
  assert.equal(allowsFilebasePutCors({ CORSRules: [{ ...policy.CORSRules[0], AllowedMethods: ['GET'] }] },
    'https://deploy-preview-21--bharatfinservadmin.netlify.app'), false);
  assert.equal(allowsFilebasePutCors({ CORSRules: [{ ...policy.CORSRules[0], AllowedHeaders: ['x-amz-date'] }] },
    'https://deploy-preview-21--bharatfinservadmin.netlify.app'), false);
  assert.equal(allowsFilebasePutCors({ CORSRules: [] },
    'https://deploy-preview-21--bharatfinservadmin.netlify.app'), false);
});

test('Filebase OPTIONS probe requires a successful status and matching Allow-Origin, Allow-Methods and Allow-Headers', () => {
  const valid = validateFilebasePutPreflight({
    status: 200,
    allowOrigin: 'https://deploy-preview-21--bharatfinservadmin.netlify.app',
    allowMethods: 'GET, PUT, HEAD',
    allowHeaders: '*',
  }, 'https://deploy-preview-21--bharatfinservadmin.netlify.app');
  assert.equal(valid.ok, true);

  const deniedOrigin = validateFilebasePutPreflight({
    status: 200,
    allowOrigin: 'https://deploy-preview-19--bharatfinservadmin.netlify.app',
    allowMethods: 'GET, PUT, HEAD',
    allowHeaders: '*',
  }, 'https://deploy-preview-21--bharatfinservadmin.netlify.app');
  assert.equal(deniedOrigin.ok, false);
  assert.equal(deniedOrigin.originAllowed, false);

  const deniedHeader = validateFilebasePutPreflight({
    status: 200,
    allowOrigin: 'https://deploy-preview-21--bharatfinservadmin.netlify.app',
    allowMethods: 'GET, PUT, HEAD',
    allowHeaders: 'x-amz-date',
  }, 'https://deploy-preview-21--bharatfinservadmin.netlify.app');
  assert.equal(deniedHeader.ok, false);
  assert.equal(deniedHeader.headersAllowed, false);

  const failedStatus = validateFilebasePutPreflight({
    status: 403,
    allowOrigin: '',
    allowMethods: '',
    allowHeaders: '',
  }, 'https://deploy-preview-21--bharatfinservadmin.netlify.app');
  assert.equal(failedStatus.ok, false);
});
