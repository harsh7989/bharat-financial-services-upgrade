import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const main = readFileSync(new URL('../src/main.jsx', import.meta.url), 'utf8');
const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

test('Netlify app and Deploy Preview root open the authenticated login page', () => {
  assert.match(main, /hostname === 'bharatfinservadmin\\.netlify\\.app'/);
  assert.match(main, /deploy-preview-\\\\d\\+--bharatfinservadmin/);
  assert.match(main, /isNetlifyAppHost/);
});

test('login and workspace paths and both legacy/current portal hostnames open the app', () => {
  assert.match(main, /path === '\/login'/);
  assert.match(main, /hostname === 'workspace\\.bharatfinance\\.capital'/);
  assert.match(main, /hostname === 'portal\\.bharatfinance\\.capital'/);
  assert.match(main, /path === '\/workspace'/);
});

test('public customer homepage is not replaced by the internal login app', () => {
  assert.match(main, /isWorkspace \? <App \/> : <PublicSite \/>/);
  assert.doesNotMatch(main, /hostname === 'bharatfinance\\.capital'/);
});

test('Operations Center is removed from navigation, route rendering and bundle imports', () => {
  assert.doesNotMatch(app, /BFSOpsCenter|Operations Center|id:'ops'|view==='ops'/);
  assert.doesNotMatch(app, /import \\{Activity,/);
});

test('runbook and automations remain documented without dashboard Operations Center', () => {
  assert.match(readme, /BFS-AUTOMATION-RUNBOOK/);
  assert.match(readme, /GitHub Actions/);
  assert.match(readme, /no Operations Center page in the dashboard/);
});
