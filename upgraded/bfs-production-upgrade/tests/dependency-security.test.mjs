import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const packageLock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'));

test('Firebase Realtime Database websocket chain stays on patched websocket-driver', () => {
  assert.equal(packageJson.overrides?.['websocket-driver'], '^0.8.3');
  assert.equal(packageLock.packages?.['node_modules/websocket-driver']?.version, '0.8.3');
});
