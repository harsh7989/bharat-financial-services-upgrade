import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { assertStaffRoutePermission } from '../netlify/functions/shared/access-control.mjs';

function makeStaff(permissions = {}) {
  return {
    uid: 'staff-1',
    role: 'staff',
    staffRoleId: 'role-1',
    staffRole: {
      id: 'role-1',
      active: true,
      agentTypeScope: 'all',
      permissions,
    },
  };
}

test('staff route permissions cover Direct UPI payment endpoints', () => {
  const reader = makeStaff({ 'payments.read': true });
  assert.equal(assertStaffRoutePermission(reader, 'admin-upi-payments'), true);
  assert.throws(() => assertStaffRoutePermission(reader, 'upi-create-payment-link'), /permission/i);
  assert.throws(() => assertStaffRoutePermission(reader, 'admin-upi-action'), /permission/i);
  assert.throws(() => assertStaffRoutePermission(reader, 'upi-create-order'), /permission/i);

  const linkManager = makeStaff({ 'payments.attach_external': true });
  assert.equal(assertStaffRoutePermission(linkManager, 'upi-create-payment-link'), true);
  assert.equal(assertStaffRoutePermission(linkManager, 'upi-create-order'), true);
  assert.equal(assertStaffRoutePermission(linkManager, 'admin-upi-action'), true);
});

test('review-agent-application rechecks upiOrders with the Direct UPI schema inside transaction', async () => {
  const src = await readFile(new URL('../netlify/functions/review-agent-application.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /freshPayment\.data\(\)\.status !== 'SUCCESS'/);
  assert.doesNotMatch(src, /freshPayment\.data\(\)\.applicationId !== applicationId/);
  assert.match(src, /freshOrder\.status !== 'PAID_VERIFIED'/);
  assert.match(src, /freshOrder\.targetType !== 'application'/);
  assert.match(src, /freshOrder\.targetId !== applicationId/);
  assert.match(src, /Number\(freshOrder\.amountPaid \|\| 0\) \+ 0\.01 < expectedFee/);
});

test('upi-public-checkout atomically reserves active order creation via orderCreationLock transaction', async () => {
  const src = await readFile(new URL('../netlify/functions/upi-public-checkout.mjs', import.meta.url), 'utf8');
  assert.match(src, /orderCreationLock/);
  assert.match(src, /db\.runTransaction/);
  assert.match(src, /freshLink\.orderCreationLock\?\.lockId !== lockId/);
  assert.match(src, /FieldValue\.delete\(\)/);
});

test('upi-create-order allows unassigned self-payment only for the matching application owner', async () => {
  const src = await readFile(new URL('../netlify/functions/upi-create-order.mjs', import.meta.url), 'utf8');
  assert.match(src, /requireUser\(request,\s*\['unassigned',\s*'applicant',\s*'admin',\s*'staff'\]\)/);
  assert.match(src, /\['applicant',\s*'unassigned'\]\.includes\(user\.role\)\s*&&\s*app\.uid !== user\.uid/);
});

test('App.tsx skips owner-only getAgents for staff and isolates secondary loads with Promise.allSettled', async () => {
  const src = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(src, /Promise\.allSettled\(\[/);
  assert.match(src, /currentUser\.role === 'admin' \? bfsApi\.getAgents\(\)/);
});

test('liveBridge aligns proxy uploads to 4 MB / 6mb, forwards agent status reason, and authenticates payment status GET', async () => {
  const src = await readFile(new URL('../server/liveBridge.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /limit:\s*'22mb'/);
  assert.doesNotMatch(src, /bytes\.length > 15 \* 1024 \* 1024/);
  assert.match(src, /express\.json\(\{ limit: '6mb' \}\)/);
  assert.match(src, /bytes\.length > 4 \* 1024 \* 1024/);
  assert.match(src, /body: \{ uid, action, reason \}/);
  assert.match(src, /adminAuth\.verifyIdToken\(match\[1\], true\)/);
  assert.match(src, /role === 'admin' \|\| data\.uid === decoded\.uid/);
});

test('AgentsPanel collects a reason via inline form without browser prompt dialogs', async () => {
  const src = await readFile(new URL('../src/components/ApplicationsAndAgents.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /window\.prompt/);
  assert.match(src, /bfsApi\.setAgentStatus\(pendingAction\.agent\.uid, pendingAction\.next, trimmed\)/);
});

test('package.json uses tsx for start and keeps regression tests in npm test', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.scripts.start, 'tsx server.ts');
  assert.ok(pkg.dependencies?.tsx, 'tsx must be in dependencies for production npm start');
  assert.match(pkg.scripts.test, /codex-pr29-fixes\.test\.mjs/);
  assert.match(pkg.scripts.test, /direct-upi-bfs\.test\.mjs/);
  assert.match(pkg.scripts.test, /upload-security\.test\.mjs/);
  assert.match(pkg.scripts.test, /lead-assignment-access\.test\.mjs/);
  assert.match(pkg.scripts.test, /verification-permissions\.test\.mjs/);
});

test('App.tsx settles base summary, leads, and notifications independently for scoped staff', async () => {
  const src = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const matches = src.match(/Promise\.allSettled\(\[/g) || [];
  assert.ok(matches.length >= 2, 'Expected both base and secondary loads to use Promise.allSettled');
});

test('UPI order, payment-link creation, and cancellation enforce staff application/lead/owner scope', async () => {
  const [orderSrc, linkSrc, actionSrc, listSrc] = await Promise.all([
    readFile(new URL('../netlify/functions/upi-create-order.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../netlify/functions/upi-create-payment-link.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../netlify/functions/admin-upi-action.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../netlify/functions/admin-upi-payments.mjs', import.meta.url), 'utf8'),
  ]);
  assert.match(orderSrc, /getApplicationForUser\(user,\s*targetId,\s*'payments\.attach_external'\)/);
  assert.match(linkSrc, /getApplicationForUser\(user,\s*targetId,\s*'payments\.attach_external'\)/);
  assert.match(actionSrc, /getApplicationForUser\(user,\s*link\.targetId,\s*'payments\.attach_external'\)/);
  assert.match(actionSrc, /getLeadForUser\(user,\s*link\.targetId,\s*'payments\.attach_external'\)/);
  assert.match(actionSrc, /link\.createdByUid !== user\.uid/);
  assert.match(listSrc, /\[\.\.\.orders,\s*\.\.\.links\]\.filter\(x => x\.targetType === 'application'\)/);
});

test('public checkout submit_utr enforces status checks, deduplicates unchanged UTRs, and throttles submissions', async () => {
  const src = await readFile(new URL('../netlify/functions/upi-public-checkout.mjs', import.meta.url), 'utf8');
  assert.match(src, /utrSubmitCount/);
  assert.match(src, /utrLastSubmittedAtMs/);
  assert.match(src, /utrSubmitWindowStartMs/);
  assert.match(src, /String\(fresh\.payerSubmittedUtr \|\| ''\)\.trim\(\)\.toUpperCase\(\) === utr/);
  assert.match(src, /status:\s*429/);
});

test('Direct UPI gateway scopes auto-matching by receivingVpa and active merchant apps', async () => {
  const dbSrc = await readFile(new URL('../services/direct-upi-gateway/src/db.ts', import.meta.url), 'utf8');
  assert.match(dbSrc, /activeVpas\.length === 1/);
  assert.match(dbSrc, /LOWER\(TRIM\(o\.merchant_vpa\)\) = \?/);
  assert.match(dbSrc, /JOIN apps a ON a\.app_id = o\.app_id AND a\.active = 1/);
});

test('payment-link creation uses high-entropy IDs and atomic create() with collision retry', async () => {
  const src = await readFile(new URL('../netlify/functions/upi-create-payment-link.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /randomBytes\(3\)/);
  assert.match(src, /randomBytes\(9\)/);
  assert.match(src, /\.doc\(candidate\)\.create\(/);
  assert.match(src, /already-exists/);
});

test('liveBridge enforces staff programme scope on application payment-status reads', async () => {
  const src = await readFile(new URL('../server/liveBridge.ts', import.meta.url), 'utf8');
  assert.match(src, /const appAgentType = data\.agentType === 'sales' \? 'sales' : 'csc'/);
  assert.match(src, /const scopeAllowed = roleScope === 'all' \|\| roleScope === appAgentType/);
  assert.match(src, /scopeAllowed &&/);
});

test('admin-upi-action preserves verified paid state when cancelling a payment link', async () => {
  const src = await readFile(new URL('../netlify/functions/admin-upi-action.mjs', import.meta.url), 'utf8');
  assert.match(src, /gwStatus = String\(gwRes\?\.order\?\.status \|\| ''\)\.toUpperCase\(\)/);
  assert.match(src, /nonCancellableStatuses\.has\(gwStatus\)/);
  assert.match(src, /await db\.runTransaction\(async tx =>/);
  assert.match(src, /freshOrder\.paidAtMs/);
});

test('admin-staff-access uses create() for new roles and update() to replace permissions on custom role edits', async () => {
  const src = await readFile(new URL('../netlify/functions/admin-staff-access.mjs', import.meta.url), 'utf8');
  assert.match(src, /await roleRef\.create\(/);
  assert.match(src, /await roleRef\.update\(/);
});

test('staff member toggle/revoke route is wired in liveBridge and protects System Owner and self accounts', async () => {
  const [bridgeSrc, fnSrc, uiSrc] = await Promise.all([
    readFile(new URL('../server/liveBridge.ts', import.meta.url), 'utf8'),
    readFile(new URL('../netlify/functions/admin-staff-access.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/StaffAndQuestions.tsx', import.meta.url), 'utf8'),
  ]);
  assert.match(bridgeSrc, /app\.patch\('\/api\/staff\/members\/:uid\/toggle'/);
  assert.match(bridgeSrc, /isSystemOwner: Boolean\(u\.isSystemOwner \|\| u\.role === 'admin'\)/);
  assert.match(fnSrc, /process\.env\.PRIMARY_ADMIN_EMAIL/);
  assert.match(fnSrc, /targetClaims\.role === 'admin'/);
  assert.match(fnSrc, /target\.uid === actor\.uid/);
  assert.match(fnSrc, /effectiveAction = action === 'toggle'/);
  assert.match(uiSrc, /const isSelf = Boolean\(currentUserUid && m\.uid === currentUserUid\)/);
  assert.match(uiSrc, /isProtectedOwner \?/);
  assert.doesNotMatch(uiSrc, /window\.confirm/);
});

test('PR #29 round 4: App.tsx isolates payment refresh from leads and dashboard summary', async () => {
  const src = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(src, /const payRes = await bfsApi\.getPayments\(\);/);
  assert.match(src, /const \[leadsRes, sumRes\] = await Promise\.allSettled\(\[\s*bfsApi\.getLeads\(\),\s*bfsApi\.getSummary\(\),\s*\]\);/);
});

test('PR #29 round 4: admin-upi-payments preserves creator standalone links and strips internal createdByUid', async () => {
  const src = await readFile(new URL('../netlify/functions/admin-upi-payments.mjs', import.meta.url), 'utf8');
  assert.match(src, /o\.targetType === 'standalone' && o\.createdByUid === user\.uid/);
  assert.match(src, /l\.targetType === 'standalone' && l\.createdByUid === user\.uid/);
  assert.match(src, /createdByUid: _createdByUid/);
});

test('PR #29 round 4: admin-upi-action atomically reserves unmatched credit before matching and surfaces conflicts', async () => {
  const src = await readFile(new URL('../netlify/functions/admin-upi-action.mjs', import.meta.url), 'utf8');
  assert.match(src, /status:\s*'MATCHING'/);
  assert.match(src, /matchingLockId:\s*lockId/);
  assert.match(src, /if \(gwErr\?\.status !== 404\)\s*\{\s*throw gwErr;/);
  assert.match(src, /await releaseLock\(\);/);
});

test('PR #29 round 4: direct-upi-gateway requires Node >=22.13.0 and processes IMAP UIDVALIDITY resets', async () => {
  const [pkgRaw, imapSrc, serverSrc, dbSrc] = await Promise.all([
    readFile(new URL('../services/direct-upi-gateway/package.json', import.meta.url), 'utf8'),
    readFile(new URL('../services/direct-upi-gateway/src/imap.ts', import.meta.url), 'utf8'),
    readFile(new URL('../services/direct-upi-gateway/src/server.ts', import.meta.url), 'utf8'),
    readFile(new URL('../services/direct-upi-gateway/src/db.ts', import.meta.url), 'utf8'),
  ]);
  const pkg = JSON.parse(pkgRaw);
  assert.equal(pkg.engines?.node, '>=22.13.0');
  assert.match(imapSrc, /const isReset = cursor\.uidValidity !== ''/);
  assert.match(imapSrc, /if \(isReset\)\s*\{\s*processMessage\(msg, uid\);/);
  assert.match(serverSrc, /headerStr\(req, 'x-real-ip'\)/);
  assert.match(serverSrc, /health:\$\{ip\}/);
  assert.match(serverSrc, /app:\$\{app\.appId\}/);
  assert.match(dbSrc, /this\.expireStaleOrdersTx\(nowMs, merchantVpa\)/);
});
