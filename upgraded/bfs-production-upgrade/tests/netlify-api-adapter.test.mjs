import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

let bundledHandler;
let bundledNativeHandler;
let tmpDir;

test.before(async () => {
  // Ensure production Firebase env vars are absent so we verify strict fail-closed behavior.
  delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  delete process.env.VITE_FIREBASE_API_KEY;
  delete process.env.VITE_FIREBASE_PROJECT_ID;
  process.env.NETLIFY = 'true';
  process.env.NODE_ENV = 'production';

  tmpDir = fs.mkdtempSync(path.join(process.cwd(), '.tmp-netlify-api-test-'));
  const outfile = path.join(tmpDir, 'api.mjs');

  await esbuild.build({
    entryPoints: ['netlify/functions/api.mjs'],
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    outfile,
    external: [
      'firebase-admin',
      'firebase-admin/*',
      '@aws-sdk/client-s3',
      '@aws-sdk/s3-request-presigner',
      'pdf-lib',
    ],
    banner: {
      js: `import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);`,
    },
  });

  const mod = await import(pathToFileURL(outfile).href);
  assert.equal(typeof mod.lambdaHandler, 'function', 'Lambda adapter must remain testable');
  assert.equal(typeof mod.default, 'function', 'Netlify modern runtime default export must exist');
  bundledHandler = mod.lambdaHandler;
  bundledNativeHandler = mod.default;
});

test.after(() => {
  if (tmpDir && fs.existsSync(tmpDir)) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

async function invoke(method, rawPath, { headers = {}, body = undefined } = {}) {
  const event = {
    httpMethod: method,
    path: rawPath,
    rawUrl: `https://bharatfinance.capital${rawPath}`,
    headers: {
      host: 'bharatfinance.capital',
      'x-forwarded-proto': 'https',
      ...headers,
    },
    queryStringParameters: null,
    multiValueQueryStringParameters: null,
    body: body === undefined ? null : JSON.stringify(body),
    isBase64Encoded: false,
  };
  const res = await bundledHandler(event, {});
  const json = res.body ? JSON.parse(res.body) : null;
  return { statusCode: res.statusCode, headers: res.headers || {}, body: json };
}

test('modern Netlify runtime wrapper accepts a Web Request', async () => {
  const response = await bundledNativeHandler(
    new Request('https://bharatfinance.capital/api/auth/config'),
    {}
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.mode, 'unconfigured');
});

test('bundled Netlify API returns unconfigured (never preview) on /api/auth/config when Firebase is missing', async () => {
  const res = await invoke('GET', '/api/auth/config');
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.mode, 'unconfigured');
  assert.equal(res.body.serverConfigured, false);
  assert.equal(res.body.firebaseConfig, null);
});

test('bundled Netlify API normalizes /.netlify/functions/api/* rewrite paths', async () => {
  const res = await invoke('GET', '/.netlify/functions/api/auth/config');
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.mode, 'unconfigured');
});

test('bundled Netlify API returns 503 on /api/health without leaking secrets when unconfigured', async () => {
  const res = await invoke('GET', '/api/health');
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.mode, 'unconfigured');
});

test('strict production never exposes demo accounts or demo session login', async () => {
  const demoList = await invoke('GET', '/api/auth/demo-accounts');
  assert.equal(demoList.statusCode, 503);
  assert.equal(demoList.body.accounts, undefined);

  const demoLogin = await invoke('POST', '/api/auth/session', {
    headers: { 'content-type': 'application/json' },
    body: { uid: 'uid-admin-harsh' },
  });
  assert.equal(demoLogin.statusCode, 503);
  assert.equal(demoLogin.body.token, undefined);
});

test('all core protected API routes fail closed with 503 (no demo fallback) when Firebase is missing', async () => {
  const routes = [
    ['GET', '/api/auth/me'],
    ['GET', '/api/leads'],
    ['GET', '/api/leads/BFS-1001/televerification'],
    ['GET', '/api/leads/BFS-1001/documents'],
    ['GET', '/api/applications'],
    ['GET', '/api/payments'],
    ['GET', '/api/staff'],
    ['GET', '/api/audit'],
  ];

  for (const [method, route] of routes) {
    const res = await invoke(method, route);
    assert.equal(res.statusCode, 503, `${method} ${route} must fail closed with 503 when unconfigured`);
    assert.match(String(res.body?.error || ''), /not configured/i);
  }
});

test('security headers are applied on Netlify API responses', async () => {
  const res = await invoke('GET', '/api/auth/config');
  const lower = Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k.toLowerCase(), v]));
  assert.equal(lower['x-content-type-options'], 'nosniff');
  assert.equal(lower['x-frame-options'], 'DENY');
  assert.equal(lower['referrer-policy'], 'strict-origin-when-cross-origin');
});
