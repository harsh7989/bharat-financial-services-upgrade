process.env.R2_ACCESS_KEY_ID = 'TEST_ACCESS_KEY';
process.env.R2_SECRET_ACCESS_KEY = 'TEST_SECRET_KEY';
process.env.R2_BUCKET_NAME = 'bhrat-financial';
process.env.R2_ENDPOINT = 'https://s3.filebase.io';

const { default: test } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { signedPut } = await import('../netlify/functions/shared/r2.mjs');

test('Filebase browser PUT presigns the expected headers without SDK-generated CRC32 checksum parameters', async () => {
  const signed = await signedPut(
    'staging/11111111-1111-4111-8111-111111111111',
    'application/pdf',
    1960000,
    300,
  );
  const url = new URL(signed);
  const query = url.searchParams;
  const signedHeaders = (query.get('X-Amz-SignedHeaders') || '').toLowerCase().split(';');

  assert.equal(query.get('X-Amz-Expires'), '300');
  assert.ok(signedHeaders.includes('content-type'));
  assert.ok(signedHeaders.includes('content-length'));
  assert.ok(signedHeaders.includes('host'));
  assert.equal(query.has('x-amz-checksum-crc32'), false);
  assert.equal(query.has('x-amz-sdk-checksum-algorithm'), false);
});
