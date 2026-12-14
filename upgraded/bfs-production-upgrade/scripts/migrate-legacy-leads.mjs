import { lstat, readFile } from 'node:fs/promises';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import {
  assertLegacyImportBackupMatchesSource,
  buildLegacyLeadImportPlan,
  createLegacyImportPlanSha256,
  validateLegacyImportAuthUsers,
} from './legacy-lead-import.mjs';

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const allowedFlags = new Set(['--apply', '--dry-run', '--confirm', '--backup-file', '--expected-plan-sha256']);
const values = new Map();

for (let index = 0; index < args.length; index++) {
  const arg = args[index];
  if (!allowedFlags.has(arg)) throw new Error('Unknown migration option: ' + arg);
  if (arg === '--apply' || arg === '--dry-run') continue;
  const value = args[index + 1];
  if (!value || value.startsWith('--') || values.has(arg)) {
    throw new Error('Missing or duplicate value for ' + arg + '.');
  }
  values.set(arg, value);
  index++;
}

if (APPLY && args.includes('--dry-run')) throw new Error('Choose either --dry-run or --apply, not both.');
if (!APPLY && values.size > 0) throw new Error('Backup and confirmation options are accepted only with --apply.');
if (APPLY && values.get('--confirm') !== 'APPLY') {
  throw new Error('Applying the legacy import requires the exact --confirm APPLY option.');
}
if (APPLY && (!values.get('--backup-file') || !/^[a-f0-9]{64}$/.test(values.get('--expected-plan-sha256') || ''))) {
  throw new Error('Applying the legacy import requires a private backup file and the dry-run plan SHA-256.');
}

const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON is required on the trusted server runner.');
const key = JSON.parse(raw);
if (key.project_id !== 'bharat-financial-services') {
  throw new Error('Refusing to run: service-account project_id is not bharat-financial-services.');
}
if (!key.private_key || !key.client_email) throw new Error('Firebase service account JSON is missing required fields.');
key.private_key = String(key.private_key).replace(/\\n/g, '\n');

let mapping;
try {
  mapping = JSON.parse(process.env.LEGACY_AGENT_UID_MAP || '{}');
} catch {
  throw new Error('LEGACY_AGENT_UID_MAP is not valid JSON.');
}
if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) {
  throw new Error('LEGACY_AGENT_UID_MAP must be a JSON object.');
}

const app = getApps()[0] || initializeApp({ credential: cert(key) });
const db = getFirestore(app);
const auth = getAuth(app);
const sourceRef = db.collection('bfs_demo').doc('leads');
const sourceSnapshot = await sourceRef.get();

if (!sourceSnapshot.exists) {
  console.log(JSON.stringify({
    mode: APPLY ? 'apply' : 'dry-run',
    eligible: 0,
    message: 'No legacy bfs_demo/leads document exists. No writes were made.',
  }, null, 2));
  process.exit(0);
}

const sourceData = sourceSnapshot.data();
const items = Array.isArray(sourceData.items) ? sourceData.items : [];
const firstPlan = buildLegacyLeadImportPlan(items, mapping, new Set(), new Date(0));
const existingIds = new Set();
const allRefs = firstPlan.records.map(record => db.collection('leads').doc(record.id));

for (let index = 0; index < allRefs.length; index += 250) {
  const snapshots = await db.getAll(...allRefs.slice(index, index + 250));
  for (const snapshot of snapshots) {
    if (snapshot.exists) existingIds.add(snapshot.id);
  }
}

const plan = buildLegacyLeadImportPlan(items, mapping, existingIds, FieldValue.serverTimestamp());
const planSha256 = createLegacyImportPlanSha256(plan);

if (plan.records.length === 0) {
  console.log(JSON.stringify({
    mode: APPLY ? 'apply' : 'dry-run',
    ...plan.counts,
    eligible: 0,
    validatedAccounts: 0,
    planSha256,
    message: 'No eligible legacy leads were found. No writes were made.',
  }, null, 2));
  if (APPLY) throw new Error('No eligible legacy leads remain; refusing an empty apply.');
  process.exit(0);
}

const authUsers = new Map();
for (const record of plan.records) {
  if (authUsers.has(record.uid)) continue;
  try {
    const user = await auth.getUser(record.uid);
    authUsers.set(record.uid, { email: user.email || null, disabled: Boolean(user.disabled) });
  } catch {
    authUsers.set(record.uid, null);
  }
}
validateLegacyImportAuthUsers(plan, authUsers);

console.log(JSON.stringify({
  mode: APPLY ? 'apply' : 'dry-run',
  ...plan.counts,
  eligible: plan.records.length,
  validatedAccounts: authUsers.size,
  planSha256,
  backupRequiredForApply: true,
}, null, 2));

if (!APPLY) {
  console.log('Dry-run only. No Firestore writes were made.');
  process.exit(0);
}

if (values.get('--expected-plan-sha256') !== planSha256) {
  throw new Error('Current import plan differs from the reviewed dry-run; refusing to write.');
}

const backupPath = values.get('--backup-file');
const backupStats = await lstat(backupPath);
if (!backupStats.isFile() || (backupStats.mode & 0o077) !== 0) {
  throw new Error('Pre-import backup must be a regular file with private permissions (0600).');
}
const backup = JSON.parse(await readFile(backupPath, 'utf8'));
assertLegacyImportBackupMatchesSource(backup, sourceData, key.project_id);

const latestSource = await sourceRef.get();
if (!latestSource.exists || JSON.stringify(latestSource.data().items ?? []) !== JSON.stringify(sourceData.items ?? [])) {
  throw new Error('Legacy source changed after the dry-run; refusing to import.');
}

const latestRefs = plan.records.map(record => db.collection('leads').doc(record.id));
for (let index = 0; index < latestRefs.length; index += 250) {
  const snapshots = await db.getAll(...latestRefs.slice(index, index + 250));
  if (snapshots.some(snapshot => snapshot.exists)) {
    throw new Error('A planned lead already exists after the dry-run; rerun the dry-run before applying.');
  }
}

let migrated = 0;
for (let index = 0; index < plan.records.length; index += 200) {
  const chunk = plan.records.slice(index, index + 200);
  const batch = db.batch();

  for (const record of chunk) {
    const leadRef = db.collection('leads').doc(record.id);
    const notesRef = leadRef.collection('adminNotes').doc('current');
    batch.create(leadRef, {
      ...record.lead,
      updatedAt: FieldValue.serverTimestamp(),
      migratedFrom: 'bfs_demo/leads',
    });
    if (record.internalNote) {
      batch.create(notesRef, {
        internal: record.internalNote,
        updatedAt: FieldValue.serverTimestamp(),
        updatedByUid: 'system:migrate-legacy-leads',
      });
    }
  }

  await batch.commit();
  migrated += chunk.length;
}

let verified = 0;
for (const record of plan.records) {
  const leadRef = db.collection('leads').doc(record.id);
  const leadSnapshot = await leadRef.get();
  if (!leadSnapshot.exists) throw new Error('Post-import verification failed: a lead document is missing.');
  const data = leadSnapshot.data();

  if (
    data.ownerUid !== record.uid
    || data.agentType !== record.lead.agentType
    || Object.prototype.hasOwnProperty.call(data, 'internal')
    || Object.prototype.hasOwnProperty.call(data, 'assignedStaffUids')
    || Object.prototype.hasOwnProperty.call(data, 'assignedStaffUid')
  ) {
    throw new Error('Post-import verification failed: lead ownership, programme, or private-field checks did not match.');
  }

  if (record.internalNote) {
    const noteSnapshot = await leadRef.collection('adminNotes').doc('current').get();
    if (!noteSnapshot.exists || noteSnapshot.data().internal !== record.internalNote) {
      throw new Error('Post-import verification failed: a private note is missing or incorrect.');
    }
  }
  verified++;
}

const finalSource = await sourceRef.get();
if (!finalSource.exists || JSON.stringify(finalSource.data().items ?? []) !== JSON.stringify(sourceData.items ?? [])) {
  throw new Error('Post-import verification failed: the legacy source changed during import.');
}

console.log(JSON.stringify({
  mode: 'apply',
  migrated,
  verified,
  skippedDemo: plan.counts.skippedDemo,
  skippedNoUid: plan.counts.skippedNoUid,
  skippedInvalidId: plan.counts.skippedInvalidId,
  skippedExisting: plan.counts.skippedExisting,
  sourcePreserved: true,
  backupProjectId: backup.projectId,
}, null, 2));
