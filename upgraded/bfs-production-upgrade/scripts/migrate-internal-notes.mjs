import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { FieldPath, FieldValue, getFirestore } from 'firebase-admin/firestore';
import {
  isCanonicalAgentType,
  normalizeAgentType,
} from '../netlify/functions/shared/agent-types.mjs';

const APPLY = process.argv.includes('--apply');
const unknownArgs = process.argv.slice(2).filter(arg => arg !== '--apply');
if (unknownArgs.length) {
  console.error('Usage: node scripts/migrate-internal-notes.mjs [--apply]');
  process.exit(1);
}

const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
if (!raw) {
  throw new Error('Set FIREBASE_SERVICE_ACCOUNT_JSON in your local shell. Never commit it.');
}

const key = JSON.parse(raw);
if (key.project_id !== 'bharat-financial-services') {
  throw new Error('Refusing to run: service-account project_id is not bharat-financial-services.');
}
if (!key.private_key || !key.client_email) {
  throw new Error('Firebase service account JSON is missing required fields.');
}
key.private_key = key.private_key.replace(/\\n/g, '\n');

const app = getApps()[0] || initializeApp({ credential: cert(key) });
const db = getFirestore(app);
const PAGE_SIZE = 250;

const counts = {
  mode: APPLY ? 'apply' : 'dry-run',
  scanned: 0,
  legacyFieldsFound: 0,
  copied: 0,
  wouldCopy: 0,
  preservedExistingNotes: 0,
  wouldPreserveExistingNotes: 0,
  emptyFieldsRemoved: 0,
  wouldRemoveEmptyFields: 0,
  agentTypesNeedingBackfill: 0,
  agentTypesBackfilled: 0,
  wouldBackfillAgentTypes: 0,
  alreadyClean: 0,
  failed: 0,
  verificationScanned: 0,
  remainingLegacyFields: 0,
  remainingUnnormalizedAgentTypes: 0,
  migrationMarkerCompleted: false,
};

const migrationMarkerRef = db.collection('settings').doc('leadInternalNotesMigration');

// Close direct lead reads while both private notes and programme types are repaired.
// If the process stops or any document fails, the marker stays false.
if (APPLY) {
  await migrationMarkerRef.set({
    completed: false,
    status: 'running',
    startedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
}

let cursor = null;

while (true) {
  let query = db.collection('leads')
    .orderBy(FieldPath.documentId())
    .limit(PAGE_SIZE);

  if (cursor) query = query.startAfter(cursor);

  const page = await query.get();
  if (page.empty) break;

  counts.scanned += page.size;

  for (const leadDoc of page.docs) {
    const initial = leadDoc.data();
    const hasLegacyInternal = Object.prototype.hasOwnProperty.call(initial, 'internal');
    const needsTypeBackfill = !isCanonicalAgentType(initial.agentType);

    if (hasLegacyInternal) counts.legacyFieldsFound++;
    if (needsTypeBackfill) counts.agentTypesNeedingBackfill++;

    if (!hasLegacyInternal && !needsTypeBackfill) {
      counts.alreadyClean++;
      continue;
    }

    const notesRef = leadDoc.ref.collection('adminNotes').doc('current');

    try {
      if (!APPLY) {
        if (needsTypeBackfill) counts.wouldBackfillAgentTypes++;

        if (hasLegacyInternal) {
          const existingNotes = await notesRef.get();
          const existingValue = existingNotes.exists
            ? existingNotes.data().internal
            : '';
          const hasCurrentNotes = typeof existingValue === 'string'
            && existingValue.trim().length > 0;
          const legacyInternal = typeof initial.internal === 'string'
            ? initial.internal
            : '';
          const hasLegacyContent = legacyInternal.trim().length > 0;

          if (!hasLegacyContent) {
            counts.wouldRemoveEmptyFields++;
          } else if (hasCurrentNotes) {
            counts.wouldPreserveExistingNotes++;
          } else {
            counts.wouldCopy++;
          }
        }
        continue;
      }

      const outcome = await db.runTransaction(async tx => {
        const [freshLead, existingNotes] = await Promise.all([
          tx.get(leadDoc.ref),
          tx.get(notesRef),
        ]);

        if (!freshLead.exists) {
          return { noteOutcome: null, agentTypeBackfilled: false, alreadyClean: true };
        }

        const freshData = freshLead.data();
        const hasFreshInternal = Object.prototype.hasOwnProperty.call(freshData, 'internal');
        const needsFreshTypeBackfill = !isCanonicalAgentType(freshData.agentType);
        const updates = {};
        let noteOutcome = null;

        if (needsFreshTypeBackfill) {
          updates.agentType = normalizeAgentType(freshData.agentType, freshData.agent);
        }

        if (hasFreshInternal) {
          const freshInternal = typeof freshData.internal === 'string'
            ? freshData.internal
            : '';
          const hasContent = freshInternal.trim().length > 0;
          const existingValue = existingNotes.exists
            ? existingNotes.data().internal
            : '';
          const hasCurrentNotes = typeof existingValue === 'string'
            && existingValue.trim().length > 0;

          if (hasContent && !hasCurrentNotes) {
            tx.set(notesRef, {
              internal: freshInternal,
              updatedAt: FieldValue.serverTimestamp(),
              updatedByUid: 'system:migrate-internal-notes',
            }, { merge: true });
            noteOutcome = 'copied';
          } else if (hasContent) {
            noteOutcome = 'preservedExistingNotes';
          } else {
            noteOutcome = 'emptyFieldsRemoved';
          }

          updates.internal = FieldValue.delete();
        }

        if (Object.keys(updates).length > 0) {
          tx.update(leadDoc.ref, updates);
        }

        return {
          noteOutcome,
          agentTypeBackfilled: needsFreshTypeBackfill,
          alreadyClean: Object.keys(updates).length === 0,
        };
      });

      if (outcome.noteOutcome) counts[outcome.noteOutcome]++;
      if (outcome.agentTypeBackfilled) counts.agentTypesBackfilled++;
      if (outcome.alreadyClean) counts.alreadyClean++;
    } catch {
      // Do not print lead IDs, customer data, or document contents.
      counts.failed++;
    }
  }

  cursor = page.docs[page.docs.length - 1];
  if (page.size < PAGE_SIZE) break;
}

// Verify the entire collection after applying changes. The marker opens only
// when every lead has a canonical programme type and no legacy internal field.
if (APPLY && counts.failed === 0) {
  let verifyCursor = null;

  while (true) {
    let verifyQuery = db.collection('leads')
      .orderBy(FieldPath.documentId())
      .limit(PAGE_SIZE);

    if (verifyCursor) verifyQuery = verifyQuery.startAfter(verifyCursor);

    const page = await verifyQuery.get();
    if (page.empty) break;

    counts.verificationScanned += page.size;
    for (const leadDoc of page.docs) {
      const data = leadDoc.data();
      if (Object.prototype.hasOwnProperty.call(data, 'internal')) {
        counts.remainingLegacyFields++;
      }
      if (!isCanonicalAgentType(data.agentType)) {
        counts.remainingUnnormalizedAgentTypes++;
      }
    }

    verifyCursor = page.docs[page.docs.length - 1];
    if (page.size < PAGE_SIZE) break;
  }

  if (counts.remainingLegacyFields === 0 && counts.remainingUnnormalizedAgentTypes === 0) {
    await migrationMarkerRef.set({
      completed: true,
      status: 'complete',
      completedAt: FieldValue.serverTimestamp(),
      verifiedAt: FieldValue.serverTimestamp(),
      verifiedLeadCount: counts.verificationScanned,
      migrationCounts: {
        scanned: counts.scanned,
        legacyFieldsFound: counts.legacyFieldsFound,
        copied: counts.copied,
        preservedExistingNotes: counts.preservedExistingNotes,
        emptyFieldsRemoved: counts.emptyFieldsRemoved,
        agentTypesNeedingBackfill: counts.agentTypesNeedingBackfill,
        agentTypesBackfilled: counts.agentTypesBackfilled,
      },
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    counts.migrationMarkerCompleted = true;
  } else {
    counts.failed++;
  }
}

console.log(JSON.stringify(counts, null, 2));

if (counts.failed > 0) process.exitCode = 1;
