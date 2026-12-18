import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const main = readFileSync(new URL('../src/main.jsx', import.meta.url), 'utf8');
const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
const publicSite = readFileSync(new URL('../src/PublicSite.jsx', import.meta.url), 'utf8');
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

test('Netlify app and Deploy Preview roots open the authenticated app login', () => {
  assert.ok(main.includes("hostname === 'bharatfinservadmin.netlify.app'"));
  assert.ok(main.includes('deploy-preview-'));
  assert.ok(main.includes('isNetlifyAppHost'));
});

test('login and workspace paths and both portal hostnames open the app', () => {
  assert.ok(main.includes("path === '/login'"));
  assert.ok(main.includes("hostname === 'workspace.bharatfinance.capital'"));
  assert.ok(main.includes("hostname === 'portal.bharatfinance.capital'"));
  assert.ok(main.includes("path === '/workspace'"));
});

test('public customer homepage remains available and links to staff login', () => {
  assert.ok(main.includes('isWorkspace ? <App /> : <PublicSite />'));
  assert.ok(!main.includes("hostname === 'bharatfinance.capital'"));
  assert.ok(publicSite.includes('href="/workspace"'));
});

test('Operations Center is removed from navigation, route rendering and app imports', () => {
  assert.ok(!app.includes('BFSOpsCenter'));
  assert.ok(!app.includes('Operations Center'));
  assert.ok(!app.includes("id:'ops'"));
  assert.ok(!app.includes("view==='ops'"));
  assert.ok(!app.includes('Activity'));
});

test('automation remains documented without the dashboard Operations Center', () => {
  assert.ok(readme.includes('BFS-AUTOMATION-RUNBOOK'));
  assert.ok(readme.includes('GitHub Actions'));
  assert.ok(readme.includes('no Operations Center page in the dashboard'));
});
