import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { prepareLegacyLeadForImport } from '../netlify/functions/shared/agent-types.mjs';
import {
  legacyLeadImportExitCode,
  recordLegacyLeadWriteFailure,
} from './legacy-lead-import-status.mjs';

const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
if (!raw) throw new Error('Set FIREBASE_SERVICE_ACCOUNT_JSON locally.');

const key = JSON.parse(raw);
if (key.project_id !== 'bharat-financial-services') {
  throw new Error('Refusing to run: service-account project_id is not bharat-financial-services.');
}
if (!key.private_key || !key.client_email) {
  throw new Error('Firebase service account JSON is missing required fields.');
}
key.private_key = key.private_key.replace(/\\n/g, '\\n');

const app = getApps()[0] || initializeApp({ credential: cert(key) });
const db = getFirestore(app);
const mapping = JSON.parse(process.env.LEGACY_AGENT_UID_MAP || '{}');
const source = await db.collection('bfs_demo').doc('leads').get();

if (!source.exists) {
  console.log('No legacy bfs_demo/leads document exists. Nothing to migrate.');
  process.exit(0);
}

const legacy = Array.isArray(source.data().items) ? source.data().items : [];
const counts = {
  migrated: 0,
  notesMigrated: 0,
  notesAlreadyPresent: 0,
  skippedDemo: 0,
  skippedNoUid: 0,
  skippedExisting: 0,
  failedWrites: 0,
};

for (const old of legacy) {
  if (!old || typeof old !== 'object' || Array.isArray(old)) {
    counts.skippedNoUid++;
    continue;
  }
  if (old.demo === true) {
    counts.skippedDemo++;
    continue;
  }

  const uid = mapping[old.username];
  if (!uid) {
    counts.skippedNoUid++;
    continue;
  }

  const id = String(old.id || '');
  if (!/^BFS-[A-Z0-9-]{4,45}$/i.test(id)) {
    counts.skippedNoUid++;
    continue;
  }

  const { lead, internalNote } = prepareLegacyLeadForImport(old);
  const ref = db.collection('leads').doc(id);
  const notesRef = ref.collection('adminNotes').doc('current');
  const leadData = {
    ...lead,
    id,
    ownerUid: uid,
    username: old.username || '',
    amount: Number(old.amount) || 0,
    income: Number(old.income) || 0,
    agentType: lead.agentType,
    createdAt: old.date ? new Date(Number(old.date)) : FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
    migratedFrom: 'bfs_demo/leads',
  };

  try {
    const outcome = await db.runTransaction(async tx => {
      const [existingLead, existingNotes] = await Promise.all([
        tx.get(ref),
        tx.get(notesRef),
      ]);

      if (existingLead.exists) return 'existing';

      tx.create(ref, leadData);

      const existingValue = existingNotes.exists
        ? existingNotes.data().internal
        : '';
      const hasExistingNotes = typeof existingValue === 'string'
        && existingValue.trim().length > 0;

      if (internalNote && !hasExistingNotes) {
        tx.set(notesRef, {
          internal: internalNote,
          updatedAt: FieldValue.serverTimestamp(),
          updatedByUid: 'system:migrate-legacy-leads',
        }, { merge: true });
        return 'migratedWithNotes';
      }

      if (internalNote && hasExistingNotes) return 'migratedWithExistingNotes';
      return 'migrated';
    });

    if (outcome === 'existing') {
      counts.skippedExisting++;
    } else {
      counts.migrated++;
      if (outcome === 'migratedWithNotes') counts.notesMigrated++;
      if (outcome === 'migratedWithExistingNotes') counts.notesAlreadyPresent++;
    }
  } catch {
    // Do not log customer identifiers or imported customer data.
    recordLegacyLeadWriteFailure(counts);
  }
}

console.log(JSON.stringify({ ...counts, sourcePreserved: true }, null, 2));

const exitCode = legacyLeadImportExitCode(counts);
if (exitCode !== 0) {
  console.error('Import incomplete: one or more lead writes failed. Resolve the underlying errors and rerun the importer.');
}
process.exitCode = exitCode;
