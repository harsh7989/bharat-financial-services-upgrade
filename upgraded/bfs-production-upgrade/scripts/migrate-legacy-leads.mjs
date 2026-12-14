import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { prepareLegacyLeadRecord } from './legacy-lead-record.mjs';

const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
if (!raw) throw new Error('Set FIREBASE_SERVICE_ACCOUNT_JSON locally.');
const key = JSON.parse(raw);
key.private_key = key.private_key.replace(/\\n/g, '\n');
const app = getApps()[0] || initializeApp({ credential: cert(key) });
const db = getFirestore(app);
const mapping = JSON.parse(process.env.LEGACY_AGENT_UID_MAP || '{}');
const source = await db.collection('bfs_demo').doc('leads').get();
if (!source.exists) {
  console.log('No legacy bfs_demo/leads document exists. Nothing to migrate.');
  process.exit(0);
}

const legacy = source.data().items || [];
let migrated = 0, skippedDemo = 0, skippedNoUid = 0, skippedExisting = 0;
for (const old of legacy) {
  if (old.demo === true) { skippedDemo++; continue; }
  const uid = mapping[old.username];
  if (!uid) { skippedNoUid++; continue; }
  const id = String(old.id || '');
  if (!/^BFS-[A-Z0-9-]{4,45}$/i.test(id)) { skippedNoUid++; continue; }

  const ref = db.collection('leads').doc(id);
  const existing = await ref.get();
  if (existing.exists) { skippedExisting++; continue; }

  const { lead, internalNote } = prepareLegacyLeadRecord(old, uid, FieldValue.serverTimestamp());
  const batch = db.batch();
  batch.create(ref, {
    ...lead,
    updatedAt: FieldValue.serverTimestamp(),
    migratedFrom: 'bfs_demo/leads',
  });
  if (internalNote) {
    batch.create(ref.collection('adminNotes').doc('current'), {
      internal: internalNote,
      updatedAt: FieldValue.serverTimestamp(),
      updatedByUid: 'system:migrate-legacy-leads',
    });
  }
  await batch.commit();
  migrated++;
}

console.log(JSON.stringify({
  migrated, skippedDemo, skippedNoUid, skippedExisting, sourcePreserved: true,
}, null, 2));
