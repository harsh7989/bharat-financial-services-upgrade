import { writeFile } from 'node:fs/promises';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
if (!raw) throw new Error('Set FIREBASE_SERVICE_ACCOUNT_JSON in your local shell. Never commit it.');
const key = JSON.parse(raw);
key.private_key = String(key.private_key || '').replace(/\\n/g, '\n');
const app = getApps()[0] || initializeApp({ credential: cert(key) });
const db = getFirestore(app);

function serialise(value) {
  if (value === null || value === undefined) return value ?? null;
  if (value instanceof Date) return { __type: 'Date', value: value.toISOString() };
  if (typeof value?.toDate === 'function' && typeof value?.toMillis === 'function') {
    return { __type: 'Timestamp', value: value.toDate().toISOString() };
  }
  if (typeof value?.path === 'string' && typeof value?.get === 'function') {
    return { __type: 'DocumentReference', path: value.path };
  }
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    return { __type: 'Bytes', base64: Buffer.from(value).toString('base64') };
  }
  if (Array.isArray(value)) return value.map(serialise);
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, serialise(v)]));
  }
  return value;
}

async function exportCollection(collectionRef) {
  const snapshot = await collectionRef.get();
  const records = [];
  for (const doc of snapshot.docs) {
    const subcollections = {};
    for (const child of await doc.ref.listCollections()) {
      subcollections[child.id] = await exportCollection(child);
    }
    records.push({ id: doc.id, data: serialise(doc.data()), subcollections });
  }
  return records;
}

const exported = {};
for (const collectionRef of await db.listCollections()) {
  exported[collectionRef.id] = await exportCollection(collectionRef);
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const file = `firestore-backup-${stamp}.json`;
await writeFile(file, JSON.stringify({ exportedAt: new Date().toISOString(), projectId: key.project_id, collections: exported }, null, 2), { mode: 0o600 });
console.log(`Export complete: ${file}`);
console.log('This JSON export does not back up Cloudflare R2 object bytes. Back up the private R2 bucket separately.');
