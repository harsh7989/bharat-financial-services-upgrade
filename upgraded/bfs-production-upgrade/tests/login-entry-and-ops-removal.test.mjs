import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const main = readFileSync(new URL('../src/main.jsx', import.meta.url), 'utf8');
const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
const publicSite = readFileSync(new URL('../src/PublicSite.jsx', import.meta.url), 'utf8');
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

test('public website remains the default homepage, including on Netlify Deploy Previews', () => {
  assert.ok(!main.includes('isNetlifyAppHost'));
  assert.ok(main.includes('isWorkspace ? <App /> : <PublicSite />'));
  assert.ok(publicSite.includes("'/terms-and-conditions': 'terms'"));
  assert.ok(publicSite.includes("'/privacy-policy': 'privacy'"));
});

test('login and workspace paths and both portal hostnames open the app', () => {
  assert.ok(main.includes("path === '/login'"));
  assert.ok(main.includes("hostname === 'workspace.bharatfinance.capital'"));
  assert.ok(main.includes("hostname === 'portal.bharatfinance.capital'"));
  assert.ok(main.includes("path === '/workspace'"));
});

test('public website login links open the dedicated login route', () => {
  const loginLinks = publicSite.match(/href="\\/login">Agent \\/ Admin login/g) || [];
  assert.equal(loginLinks.length, 2);
});

test('Operations Center is removed from navigation, route rendering and app imports', () => {
  assert.ok(!app.includes('BFSOpsCenter'));
  assert.ok(!app.includes('Operations Center'));
  assert.ok(!app.includes("id:'ops'"));
  assert.ok(!app.includes("view==='ops'"));
});

test('automation remains documented without the dashboard Operations Center', () => {
  assert.ok(readme.includes('BFS-AUTOMATION-RUNBOOK'));
  assert.ok(readme.includes('GitHub Actions'));
  assert.ok(readme.includes('no Operations Center page in the dashboard'));
});
