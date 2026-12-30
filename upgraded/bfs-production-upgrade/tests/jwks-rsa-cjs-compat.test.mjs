import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

test('jwks-rsa loads its JOSE dependency in CommonJS', () => {
  const jwksRsa = require('jwks-rsa');
  assert.ok(jwksRsa);
});
