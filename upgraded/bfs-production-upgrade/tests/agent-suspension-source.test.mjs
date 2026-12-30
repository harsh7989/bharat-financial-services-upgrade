import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('agent suspension is enforced in backend auth and Firestore reads', async () => {
  const auth = await readFile(new URL('../netlify/functions/shared/auth.mjs', import.meta.url), 'utf8');
  const rules = await readFile(new URL('../firestore.rules', import.meta.url), 'utf8');
  assert.match(auth, /isAgentSuspended\(/);
  assert.match(auth, /agentProfiles/);
  assert.match(auth, /userProfileSnapshot/);
  assert.match(rules, /function agentIsNotSuspended\(\)/);
  assert.match(rules, /function isAgent\(\) \{ return role\(\) == 'agent' && agentIsNotSuspended\(\); \}/);
  assert.match(rules, /role\(\) != 'agent' \|\| agentIsNotSuspended\(\)/);
});

test('agent management endpoints are System Owner only and the UI is admin-only', async () => {
  const list = await readFile(new URL('../netlify/functions/admin-list-agents.mjs', import.meta.url), 'utf8');
  const manage = await readFile(new URL('../netlify/functions/admin-manage-agent.mjs', import.meta.url), 'utf8');
  const app = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.match(list, /requireUser\(request, \['admin'\]\)/);
  assert.match(list, /rateLimit\(admin, 'admin-list-agents'/);
  assert.match(manage, /requireUser\(request, \['admin'\]\)/);
  assert.match(manage, /authEnforcementPending: true/);
  assert.match(manage, /adminAuth\.revokeRefreshTokens\(uid\)/);
  assert.match(app, /view==='agents'&&user\.rawRole==='admin'/);
  assert.match(app, /id:'agents',label:'Agents'/);
});
